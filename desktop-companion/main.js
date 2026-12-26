const { app, BrowserWindow, globalShortcut } = require('electron');
const { SkyBridgeClient } = require('./bridgeClient');

const SERVER_WS_URL = (process.env.NEXORA_SKY_SERVER_WS_URL || 'wss://YOUR_APP_HOST/api/sky/companion').trim();
const DEVICE_TOKEN = (process.env.NEXORA_SKY_DEVICE_TOKEN || '').trim();

let win = null;
let bridge = null;

function createStatusWindow() {
  win = new BrowserWindow({
    width: 380,
    height: 220,
    resizable: false,
    title: 'NEXORA SKY Companion',
    backgroundColor: '#1D1015',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  const html = `
    <!doctype html>
    <html>
      <body style="margin:0;padding:24px;font-family:system-ui,sans-serif;background:#1D1015;color:#F1DDE0;">
        <h2 style="margin:0 0 8px;font-size:16px;letter-spacing:0.12em;">NEXORA SKY</h2>
        <p id="s" style="margin:0 0 12px;font-size:13px;color:#D28B96;">Waiting for configuration…</p>
        <p style="margin:0;font-size:11px;color:#D28B96;opacity:0.8;">Emergency Stop shortcut: Ctrl + Shift + Escape</p>
      </body>
    </html>
  `;
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

app.whenReady().then(() => {
  createStatusWindow();

  globalShortcut.register('CommandOrControl+Shift+Escape', () => {
    bridge?.emergencyStop();
  });

  if (!DEVICE_TOKEN || SERVER_WS_URL.includes('YOUR_APP_HOST')) {
    win?.webContents.executeJavaScript(
      `document.getElementById('s').textContent = 'Set NEXORA_SKY_SERVER_WS_URL and NEXORA_SKY_DEVICE_TOKEN first.';`,
    );
    return;
  }

  bridge = new SkyBridgeClient({
    serverWsUrl: SERVER_WS_URL,
    deviceToken: DEVICE_TOKEN,
    onStatus: (status) => {
      win?.webContents.executeJavaScript(
        `document.getElementById('s').textContent = ${JSON.stringify(status)};`,
      );
    },
  });
  bridge.connect();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  bridge?.close();
});
