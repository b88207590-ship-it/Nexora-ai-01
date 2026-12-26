# NEXORA SKY — Windows Python Companion & Native Messaging Host

Real Windows 10/11 desktop automation using **Windows UI Automation (`uiautomation`)**, native mouse/keyboard control (`pyautogui`), and **Chrome Native Messaging** (`com.nexora.sky`).

## Setup
```powershell
cd python-desktop-companion
pip install -r requirements.txt
$env:NEXORA_SKY_SERVER_WS_URL="wss://<YOUR_APP_HOST>/api/sky/companion"
$env:NEXORA_SKY_DEVICE_TOKEN="nsky_<YOUR_PAIRED_TOKEN>"
python nexora_sky_agent.py
```

## Optional Persistent Continuous Voice Capture (Windows)
Keep voice listening running continuously even when switching away from the browser tab or Chrome Extension:
```powershell
pip install SpeechRecognition pyaudio
$env:NEXORA_SKY_VOICE="1"
$env:NEXORA_SKY_VOICE_LANG="en-IN"  # or "te-IN" for Telugu, "hi-IN" for Hindi
python nexora_sky_agent.py --voice
```
Listening automatically starts on **SKY ON**, recovers from silence or transient recognition hiccups, suppresses duplicate phrases, and stops immediately on **SKY OFF** or `Ctrl + Shift + Escape`.

## Optional Chrome Native Messaging Registration (Windows)
1. Create `native_messaging_host.bat` containing `@echo off` and `python "%~dp0native_messaging_host.py"`.
2. Update `path` and `allowed_origins` inside `com.nexora.sky.json` with your Chrome Extension ID from `chrome://extensions`.
3. Register in PowerShell:
   ```powershell
   New-Item -Path "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.nexora.sky" -Force |
     Set-ItemProperty -Name "(Default)" -Value "$PWD\com.nexora.sky.json"
   ```

## Safety
- Zero arbitrary AI-generated shell execution; strictly allowlisted apps and user home folders.
- Global emergency stop: `Ctrl + Shift + Escape` (or move mouse to the top-left corner via `pyautogui.FAILSAFE`).
