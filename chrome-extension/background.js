// NEXORA SKY CONNECTOR — Background Service Worker (Manifest V3)
// Connects securely via WebSocket using a one-time paired device token.

let ws = null;
let sessionActive = false;
let reconnectTimer = null;
let reconnectMs = 1500;
let manualDisconnect = false;
let currentSettings = {
  liveMouseCursor: true,
  cursorAnimation: true,
  cursorMode: 'both',
};

function isSafeHttpUrl(raw) {
  try {
    const parsed = new URL(String(raw || ''));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function send(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore closed socket
    }
  }
}

async function setStatus(text, connected = false) {
  await chrome.storage.local.set({ skyStatusText: text, skyConnected: connected });
}

async function broadcastToActiveTab(message) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id && tab.url && isSafeHttpUrl(tab.url)) {
      chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  } catch {
    // Restricted chrome:// page or no active tab
  }
}

async function reportActiveContext() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    send({
      type: 'active_context',
      activeApp: 'Google Chrome',
      activeUrl: tab.url && isSafeHttpUrl(tab.url) ? tab.url : '',
      activeTitle: tab.title || '',
    });
  } catch {
    // Ignore
  }
}

function waitForTabComplete(tabId, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(false);
    }, timeoutMs);
    function onUpdated(id, info) {
      if (id === tabId && info.status === 'complete') {
        if (done) return;
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve(true);
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['contentScript.js'],
    });
  } catch {
    // Already injected or restricted URL
  }
}

async function executeChromeStep(step) {
  const type = step?.type;
  if (type === 'get_active_tab') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active Chrome tab found.');
    return {
      message: `Active tab: ${tab.title || 'Untitled'} (${tab.url || 'restricted'})`,
      activeUrl: tab.url && isSafeHttpUrl(tab.url) ? tab.url : undefined,
      activeTitle: tab.title || undefined,
      activeApp: 'Google Chrome',
    };
  }

  if (type === 'new_tab') {
    const url = step.url && isSafeHttpUrl(step.url) ? step.url : 'https://www.google.com';
    const created = await chrome.tabs.create({ url, active: true });
    if (created.id) await waitForTabComplete(created.id, 7000);
    const updated = created.id ? await chrome.tabs.get(created.id).catch(() => created) : created;
    return {
      message: `Opened new tab: ${updated.title || url}`,
      activeUrl: updated.url && isSafeHttpUrl(updated.url) ? updated.url : url,
      activeTitle: updated.title || '',
      activeApp: 'Google Chrome',
    };
  }

  if (type === 'navigate_url' || type === 'search_google') {
    const targetUrl =
      type === 'search_google'
        ? `https://www.google.com/search?q=${encodeURIComponent(step.text || '')}`
        : step.url;
    if (!isSafeHttpUrl(targetUrl)) {
      throw new Error('Blocked unsafe URL scheme. Only http:// and https:// are permitted.');
    }
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    let tabId;
    if (active?.id && active.url && !active.url.startsWith('chrome://')) {
      await chrome.tabs.update(active.id, { url: targetUrl, active: true });
      tabId = active.id;
    } else {
      const created = await chrome.tabs.create({ url: targetUrl, active: true });
      tabId = created.id;
    }
    if (tabId) await waitForTabComplete(tabId, 8000);
    const updated = tabId ? await chrome.tabs.get(tabId).catch(() => null) : null;
    return {
      message: `Navigated to ${updated?.title || targetUrl}`,
      activeUrl: updated?.url && isSafeHttpUrl(updated.url) ? updated.url : targetUrl,
      activeTitle: updated?.title || '',
      activeApp: 'Google Chrome',
    };
  }

  if (type === 'switch_tab') {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    if (!tabs.length) throw new Error('No open Chrome tabs.');
    const q = String(step.tabQuery || '').toLowerCase();
    const activeIdx = tabs.findIndex((t) => t.active);
    let nextTab = null;
    if (q.includes('prev')) {
      nextTab = tabs[(activeIdx - 1 + tabs.length) % tabs.length];
    } else if (q.includes('next')) {
      nextTab = tabs[(activeIdx + 1) % tabs.length];
    } else {
      nextTab =
        tabs.find((t) => !t.active && ((t.title || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q))) ||
        tabs[(activeIdx + 1) % tabs.length];
    }
    if (!nextTab?.id) throw new Error('Could not find target tab.');
    await chrome.tabs.update(nextTab.id, { active: true });
    return {
      message: `Switched to tab: ${nextTab.title || nextTab.url}`,
      activeUrl: nextTab.url && isSafeHttpUrl(nextTab.url) ? nextTab.url : undefined,
      activeTitle: nextTab.title || undefined,
      activeApp: 'Google Chrome',
    };
  }

  if (type === 'go_back') {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active?.id) throw new Error('No active Chrome tab.');
    await chrome.tabs.goBack(active.id);
    return { message: 'Navigated back.', activeApp: 'Google Chrome' };
  }

  if (type === 'close_tab') {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active?.id) throw new Error('No active tab to close.');
    const title = active.title || active.url || 'tab';
    await chrome.tabs.remove(active.id);
    return { message: `Closed tab: ${title}`, activeApp: 'Google Chrome' };
  }

  if (type === 'scroll' || type === 'click_element' || type === 'fill_input') {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active?.id || !active.url || !isSafeHttpUrl(active.url)) {
      throw new Error('Cannot automate restricted Chrome system pages (chrome://). Open a regular website first.');
    }
    await ensureContentScript(active.id);
    const resp = await chrome.tabs.sendMessage(active.id, {
      type: 'SKY_DOM_ACTION',
      step,
      settings: currentSettings,
    });
    if (!resp?.ok) {
      throw new Error(resp?.message || `DOM action "${type}" failed.`);
    }
    return {
      message: resp.message,
      activeUrl: active.url,
      activeTitle: active.title || '',
      activeApp: 'Google Chrome',
    };
  }

  throw new Error(`Action "${type}" is not supported by Chrome Extension.`);
}

async function connectSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const { skyServerWsUrl, skyDeviceToken } = await chrome.storage.local.get([
    'skyServerWsUrl',
    'skyDeviceToken',
  ]);
  if (!skyServerWsUrl || !skyDeviceToken) {
    await setStatus('Enter Server URL & Pairing Token', false);
    return;
  }

  manualDisconnect = false;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    ws.close();
  }

  let url;
  try {
    url = new URL(skyServerWsUrl);
    if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
      throw new Error('Use wss:// or ws://');
    }
  } catch {
    await setStatus('Invalid WebSocket URL', false);
    return;
  }
  url.searchParams.set('token', skyDeviceToken.trim());
  url.searchParams.set('role', 'chrome_extension');
  url.searchParams.set('os', 'Chrome Browser');
  url.searchParams.set('version', '1.0.0');

  await setStatus('Connecting…', false);
  ws = new WebSocket(url.toString());

  ws.onopen = async () => {
    reconnectMs = 1500;
    await setStatus('Connected to NEXORA SKY', true);
    reportActiveContext();
  };

  ws.onmessage = async (evt) => {
    let msg;
    try {
      msg = JSON.parse(String(evt.data));
    } catch {
      return;
    }

    if (msg.type === 'settings_update' && msg.settings) {
      currentSettings = { ...currentSettings, ...msg.settings };
      if (msg.sessionStatus === 'active') sessionActive = true;
      await chrome.storage.local.set({ skySettings: currentSettings });
      broadcastToActiveTab({ type: 'SKY_SETTINGS', settings: currentSettings });
      return;
    }

    if (msg.type === 'session_start' || msg.type === 'session_resume') {
      sessionActive = true;
      reportActiveContext();
      return;
    }

    if (msg.type === 'session_pause' || msg.type === 'session_stop' || msg.type === 'emergency_stop') {
      sessionActive = false;
      broadcastToActiveTab({ type: 'SKY_CURSOR_HIDE' });
      return;
    }

    if (msg.type === 'cursor_relay' && msg.cursor) {
      broadcastToActiveTab({
        type: 'SKY_CURSOR_UPDATE',
        cursor: msg.cursor,
        settings: {
          liveMouseCursor: msg.liveMouseCursor ?? currentSettings.liveMouseCursor,
          cursorAnimation: msg.cursorAnimation ?? currentSettings.cursorAnimation,
          cursorMode: msg.cursorMode ?? currentSettings.cursorMode,
        },
      });
      return;
    }

    if (msg.type === 'execute_action') {
      if (!sessionActive) {
        sessionActive = true;
      }
      try {
        const res = await executeChromeStep(msg.step);
        send({
          type: 'action_result',
          taskId: msg.taskId,
          stepId: msg.step.id,
          ok: true,
          message: res.message,
          activeUrl: res.activeUrl,
          activeTitle: res.activeTitle,
          activeApp: res.activeApp,
        });
      } catch (err) {
        send({
          type: 'action_result',
          taskId: msg.taskId,
          stepId: msg.step.id,
          ok: false,
          message: err instanceof Error ? err.message : 'Chrome action failed.',
        });
      }
    }
  };

  ws.onclose = async () => {
    sessionActive = false;
    broadcastToActiveTab({ type: 'SKY_CURSOR_HIDE' });
    await setStatus(manualDisconnect ? 'Disconnected' : 'Disconnected · Reconnecting…', false);
    if (!manualDisconnect) {
      reconnectTimer = setTimeout(connectSocket, reconnectMs);
      reconnectMs = Math.min(15000, reconnectMs * 1.6);
    }
  };

  ws.onerror = () => {
    // Handled in onclose
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'SKY_CONNECT') {
    connectSocket().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === 'SKY_DISCONNECT') {
    manualDisconnect = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (ws) ws.close();
    setStatus('Disconnected', false).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === 'SKY_EMERGENCY_STOP') {
    sessionActive = false;
    send({ type: 'manual_input' });
    broadcastToActiveTab({ type: 'SKY_CURSOR_HIDE' });
    sendResponse({ ok: true });
    return false;
  }
  if (msg?.type === 'SKY_CURSOR_EMIT' && msg.cursor) {
    send({ type: 'cursor', ...msg.cursor });
    return false;
  }
  return false;
});

chrome.tabs.onActivated.addListener(() => {
  if (ws?.readyState === WebSocket.OPEN) reportActiveContext();
});
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.status === 'complete' && ws?.readyState === WebSocket.OPEN) reportActiveContext();
});

// Auto-reconnect on service worker wake if credentials exist
connectSocket();
