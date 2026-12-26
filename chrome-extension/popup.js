const dot = document.getElementById('dot');
const statusText = document.getElementById('statusText');
const wsUrlInput = document.getElementById('wsUrl');
const tokenInput = document.getElementById('token');

async function refresh() {
  const data = await chrome.storage.local.get([
    'skyServerWsUrl',
    'skyDeviceToken',
    'skyStatusText',
    'skyConnected',
  ]);
  if (data.skyServerWsUrl && !wsUrlInput.value) wsUrlInput.value = data.skyServerWsUrl;
  if (data.skyDeviceToken && !tokenInput.value) tokenInput.value = data.skyDeviceToken;
  statusText.textContent = data.skyStatusText || 'Disconnected';
  dot.classList.toggle('ok', Boolean(data.skyConnected));
}

document.getElementById('connectBtn').addEventListener('click', async () => {
  await chrome.storage.local.set({
    skyServerWsUrl: wsUrlInput.value.trim(),
    skyDeviceToken: tokenInput.value.trim(),
  });
  chrome.runtime.sendMessage({ type: 'SKY_CONNECT' }, () => setTimeout(refresh, 300));
});

document.getElementById('disconnectBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'SKY_DISCONNECT' }, () => setTimeout(refresh, 200));
});

document.getElementById('stopBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'SKY_EMERGENCY_STOP' }, () => {
    statusText.textContent = 'Emergency Stop sent';
    dot.classList.remove('ok');
  });
});

refresh();
chrome.storage.onChanged.addListener(() => refresh());
