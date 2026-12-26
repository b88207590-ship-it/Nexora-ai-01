# NEXORA SKY — Windows 10/11 Desktop Companion

Provides real, authorized OS-level control for **NEXORA SKY**:
- Brings already-running allowlisted apps (Chrome, Edge, VS Code, Notepad, Calculator, Explorer, Paint) to the foreground or launches them if closed
- Real OS mouse movement, left/double/right click, scrolling, and typing (via optional `@nut-tree-fork/nut-js`)
- Live normalized cursor telemetry (`x, y`, `event`, `monitorIndex`, `scaleFactor`) synchronized with **NEXORA AI** and the **Chrome Extension**
- Safe user-folder file operations (`Desktop`, `Documents`, `Downloads`) — zero arbitrary shell execution
- Emergency Stop global shortcut: `Ctrl + Shift + Escape`

## Run on Windows 10/11
```powershell
cd desktop-companion
npm install
# Optional: enable native mouse/keyboard injection
npm install @nut-tree-fork/nut-js
$env:NEXORA_SKY_SERVER_WS_URL="wss://<YOUR_APP_HOST>/api/sky/companion"
$env:NEXORA_SKY_DEVICE_TOKEN="nsky_<YOUR_ONE_TIME_TOKEN>"
npm start
```
To build an `.exe` installer: `npm run build:win`.
