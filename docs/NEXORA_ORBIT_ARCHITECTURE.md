# NEXORA SKY + NEXORA ORBIT — Architecture, Setup & Platform Report

## 1. Existing Architecture (Preserved)
- **Web Frontend**: React 19 + TypeScript + Vite 8 + Tailwind CSS (`src/App.tsx`, `src/components/SkyWorkspace.tsx`, `src/components/NexoraDynamicIsland.tsx`, `src/components/LiveOrbCanvas.tsx`, `src/components/SkyGmailCard.tsx`, `src/components/NexoraAiCursor.tsx`).
- **Central Backend**: Express + WebSockets (`server.ts`, `server/sky/skyEngine.ts`, `server/sky/jarvisOrchestrator.ts`, `server/sky/voiceCommandEngine.ts`, `server/sky/actionRouter.ts`, `server/sky/skySecurity.ts`).
- **Auth & Persistence**: Firebase Auth / Firestore preserved + in-memory Google OAuth (`gmail.modify`) + optional pairing tokens hashed via `skySecurity.ts`.
- **PWA**: `vite-plugin-pwa`, compliant PNG icons (`192`, `512`, `maskable`, `180` Apple touch icon), `OfflineIndicator`, `PWAInstallButton`, and `/?sky=1&cmd=...` deep links.

## 2. Upgraded NEXORA ORBIT Architecture
- **Web (`src/components/NexoraDynamicIsland.tsx`)**: Draggable obsidian + dark-gold floating glass pill (`localStorage` persisted offset), animated AI core, 7 real states (`IDLE`, `LISTENING`, `THINKING`, `EXECUTING`, `SPEAKING`, `COMPLETED`, `ERROR`), per-step executing device badge (`Web`, `Chrome`, `Windows`, `Android`, `Gmail`), reset-position button, Mute/Emergency Stop, and live-synced Chrome Document Picture-in-Picture mini-window.
- **Windows (`python-desktop-companion/floating_island.py`)**: Draggable always-on-top Tkinter **NEXORA ORBIT** pill connected to `nexora_sky_agent.py` (strict allowlist, zero arbitrary shell execution, `open_downloads`, `open_recent_files`, `media_control`, Windows UI Automation cursor).
- **Android (`android-companion/NexoraDynamicIslandOverlayService.kt`)**: Draggable `SYSTEM_ALERT_WINDOW` **NEXORA ORBIT** overlay paired with `NexoraForegroundService.kt`, `NexoraWakeWordEngine.kt`, and `NexoraAccessibilityService.kt`.
- **Chrome MV3 (`chrome-extension/`)**: Least-privilege tab control (`new_tab`, `switch_tab`, `close_tab`, `navigate_url`, `search_google`, `go_back`, `scroll`, `click_element`, `fill_input`, and new `read_page` visible text extractor up to 8,000 chars).

## 3. Installation Instructions

### Chrome Extension (Desktop Chrome MV3)
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `chrome-extension/` folder.
3. Click the extension icon, enter your WebSocket Server URL (`wss://<host>/api/sky/companion`) and your one-time pairing token from Settings, then click **Connect**.

### Windows Desktop Companion
```powershell
cd python-desktop-companion
python -m pip install -r requirements.txt
python nexora_sky_agent.py --server wss://<host>/api/sky/companion --token <PAIRING_TOKEN> --voice --island --tray
```
Emergency stop hotkey: `Ctrl + Shift + Esc` (or move mouse to top-left corner for PyAutoGUI failsafe).

### Android Companion
1. Open `android-companion/` in Android Studio and build/install onto your Android device.
2. Grant requested permissions transparently: Microphone, Notification, Overlay (`SYSTEM_ALERT_WINDOW`), and (optional) Accessibility Service only for authorized UI automation.
3. Enter your server WebSocket URL and pairing token to connect to your central NEXORA backend.

## 4. iPhone Capability & Limitation Report
- **Supported**: Installable PWA via Safari (`Share → Add to Home Screen`), active-page voice conversation, Gmail OAuth assistant, WhatsApp `wa.me` draft handoff with confirmation, and **Apple Shortcuts** deep linking (`https://<host>/?sky=1&cmd=Open%20YouTube`).
- **Platform Limitations (iOS Policy)**: Third-party web apps and PWAs on iOS cannot perform closed-app wake-word listening, draw floating overlays above other apps, run Chrome extensions on iPhone Chrome, or silently send WhatsApp/SMS messages.

## 5. Security & Permissions Summary
- Zero AI API keys or OAuth client secrets in client code; Google OAuth access tokens stay strictly in memory.
- `redactSecretsFromText` scrubs passwords, OTPs, API keys, and card numbers before saving task history labels.
- `isDuplicateJarvisCommand` prevents accidental duplicate command execution within 2.2 seconds.
- Mandatory user confirmation before sending WhatsApp messages, sending/replying/archiving Gmail emails, or closing active browser tabs.
- Zero arbitrary shell execution on Windows; all apps/folders/media keys are strictly allowlisted.

## 6. Real-Device Testing Checklist
- [ ] Desktop Chrome: Install extension, pair token, run `"Read this webpage and explain it"` and `"Switch to the previous tab"`.
- [ ] Windows PC: Run companion with `--island --tray`, drag **NEXORA ORBIT**, test `"Open my downloads"`, `"Open Chrome"`, `"Pause music"`, and `Ctrl+Shift+Esc` stop.
- [ ] Android Phone: Grant Overlay + Mic permissions, drag **NEXORA ORBIT** over another app, test foreground wake word and `"Open WhatsApp"`.
- [ ] iPhone Safari: Add to Home Screen, create an Apple Shortcut opening `/?sky=1&cmd=Open%20YouTube`, confirm instant launch.
- [ ] Gmail OAuth: Sign in with your Google account, read inbox, draft email, confirm send gate before sending.
