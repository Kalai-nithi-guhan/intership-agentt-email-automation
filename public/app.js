const workflowForm = document.querySelector('#workflowForm');
const submitButton = document.querySelector('#submitButton');
const messageBar = document.querySelector('#messageBar');
const configStatus = document.querySelector('#configStatus');
const stepsPanel = document.querySelector('#stepsPanel');
const resultPanel = document.querySelector('#resultPanel');
const summaryOutput = document.querySelector('#summaryOutput');
const reasonOutput = document.querySelector('#reasonOutput');
const replyOutput = document.querySelector('#replyOutput');
const stepEls = [document.querySelector('#step1'), document.querySelector('#step2'), document.querySelector('#step3')];
const defaultLabels = ['Reading email...', 'Deciding action...', 'Writing reply...'];

workflowForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setBusy(true);
  hideMessage();
  resetSteps();
  stepsPanel.classList.remove('hidden');
  resultPanel.classList.add('hidden');

  const payload = Object.fromEntries(new FormData(workflowForm).entries());

  try {
    const response = await fetch('/api/agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const err = await response.json();
      throw new Error(err.error || 'Request failed.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (line.startsWith('data: ')) handleEvent(JSON.parse(line.slice(6)));
      }
    }
  } catch (error) {
    showMessage(error instanceof Error ? error.message : 'Unexpected error.');
  } finally {
    setBusy(false);
  }
});

function handleEvent(event) {
  if (event.type === 'step') {
    const el = stepEls[event.step - 1];
    el.querySelector('.step-label').textContent = event.label;
    el.dataset.status = event.status;
  } else if (event.type === 'done') {
    const r = event.result;
    summaryOutput.textContent = r.summary;
    reasonOutput.textContent = r.reason;
    replyOutput.textContent = r.reply;
    resultPanel.classList.remove('hidden');
  } else if (event.type === 'error') {
    showMessage(event.message);
  }
}

function resetSteps() {
  stepEls.forEach((el, i) => {
    el.dataset.status = 'waiting';
    el.querySelector('.step-label').textContent = defaultLabels[i];
  });
}

async function loadConfig() {
  const res = await fetch('/api/config');
  const cfg = await res.json();
  configStatus.textContent = cfg.configured ? 'API key loaded' : 'Missing OPENROUTER_API_KEY in .env';
}

function setBusy(isBusy) {
  submitButton.disabled = isBusy;
  submitButton.textContent = isBusy ? 'Running...' : 'Run Agent';
}

function showMessage(msg) {
  messageBar.textContent = msg;
  messageBar.classList.remove('hidden');
}

function hideMessage() {
  messageBar.classList.add('hidden');
  messageBar.textContent = '';
}

loadConfig().catch((e) => showMessage(e.message));
