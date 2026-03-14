import dotenv from 'dotenv';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const port = Number(process.env.PORT || 3000);

// SQLite setup — creates emails.db next to server.js
const db = new Database(path.join(__dirname, 'emails.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS emails (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    sender    TEXT,
    subject   TEXT NOT NULL,
    body      TEXT NOT NULL,
    category  TEXT,
    priority  TEXT,
    action    TEXT,
    reason    TEXT,
    summary   TEXT,
    reply     TEXT
  )
`);
const insertEmail = db.prepare(`
  INSERT INTO emails (created_at, sender, subject, body, category, priority, action, reason, summary, reply)
  VALUES (@created_at, @sender, @subject, @body, @category, @priority, @action, @reason, @summary, @reply)
`);

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/config', (_req, res) => {
  res.json({ configured: Boolean(process.env.OPENROUTER_API_KEY) });
});

// Agent endpoint — streams each step result via Server-Sent Events
app.post('/api/agent', async (req, res) => {
  const { sender, subject, body } = req.body ?? {};

  if (!subject || !body) {
    res.status(400).json({ error: 'Subject and body are required.' });
    return;
  }
  if (!process.env.OPENROUTER_API_KEY) {
    res.status(500).json({ error: 'OpenRouter API key is not configured.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  try {
    const emailText = [`Sender: ${sender || 'Unknown'}`, `Subject: ${subject}`, '', body.trim()].join('\n');

    // Step 1 — classify
    send({ type: 'step', step: 1, label: 'Reading and classifying email...', status: 'running' });
    const classification = await classify(emailText);
    send({ type: 'step', step: 1, label: `Classified: ${classification.category} · ${classification.priority} priority`, status: 'done', data: classification });

    // Step 2 — decide action
    send({ type: 'step', step: 2, label: 'Deciding what action to take...', status: 'running' });
    const decision = await decide(emailText, classification);
    send({ type: 'step', step: 2, label: `Decision: ${decision.action}`, status: 'done', data: decision });

    // Step 3 — write reply
    send({ type: 'step', step: 3, label: 'Writing the reply...', status: 'running' });
    const output = await reply(emailText, classification, decision);
    send({ type: 'step', step: 3, label: 'Reply ready', status: 'done', data: output });

    const result = { ...classification, ...decision, ...output };

    // Persist to SQLite
    insertEmail.run({
      created_at: new Date().toISOString(),
      sender: sender || null,
      subject,
      body,
      category: classification.category,
      priority: classification.priority,
      action: decision.action,
      reason: decision.reason,
      summary: output.summary,
      reply: output.reply
    });

    send({ type: 'done', result });
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : 'Unexpected error.' });
  } finally {
    res.end();
  }
});

app.listen(port, () => {
  console.log(`Agent running on http://localhost:${port}`);
});

async function classify(emailText) {
  const prompt = `You are an internal HR email classifier.
Read the email and return JSON only:
{"category": "Leave|Payroll|Onboarding|Access|IT Support|Other", "priority": "Low|Medium|High"}

Email:
${emailText}`;
  const raw = await llm(prompt);
  return parseJson(raw, ['category', 'priority']);
}

async function decide(emailText, classification) {
  const prompt = `You are a routing agent for internal HR support.
Based on the email and its classification, decide the action.

Email:
${emailText}

Classification: ${JSON.stringify(classification)}

Return JSON only:
{"action": "Auto Reply|Escalate to HR|Escalate to IT|Escalate to Operations", "reason": "one sentence"}

Rules:
- Escalate salary disputes, payroll mismatch, harassment or legal issues to HR.
- Escalate system or device problems to IT.
- Auto Reply for routine questions about leave, onboarding, or policy.`;
  const raw = await llm(prompt);
  return parseJson(raw, ['action', 'reason']);
}

async function reply(emailText, classification, decision) {
  const prompt = `You are writing a short internal support email reply.
Category: ${classification.category}, Priority: ${classification.priority}, Action: ${decision.action}

Original email:
${emailText}

Return JSON only:
{"summary": "one-line summary of the issue", "reply": "professional reply under 80 words"}

If action is Escalate, say the issue was forwarded to the right team and they will respond shortly.`;
  const raw = await llm(prompt);
  return parseJson(raw, ['summary', 'reply']);
}

async function llm(userPrompt) {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'http://localhost:3000',
      'X-Title': 'Email Agent'
    },
    body: JSON.stringify({
      model: process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini',
      messages: [
        { role: 'system', content: 'Return valid JSON only. No markdown fences. No extra text.' },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.2
    })
  });

  if (!response.ok) {
    const txt = await response.text();
    throw new Error(`OpenRouter error ${response.status}: ${txt}`);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response from OpenRouter.');
  return content;
}

function parseJson(text, requiredKeys) {
  const match = text.trim().match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = match ? match[1] : text.trim();
  const parsed = JSON.parse(candidate);
  for (const key of requiredKeys) {
    if (!(key in parsed)) throw new Error(`Missing field in AI response: ${key}`);
  }
  return parsed;
}
