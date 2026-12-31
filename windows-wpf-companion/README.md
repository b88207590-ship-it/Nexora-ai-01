# NEXORA SKY — Windows Native Companion (C# / .NET 8 WPF)

Provides true OS-level **NEXORA ORBIT** floating cursor overlay, Win32 mouse/keyboard execution, allowlisted application launching with real window-handle verification, media/volume keys, and an authenticated local + WebSocket bridge back to NEXORA SKY.

## Requirements
- Windows 10/11
- [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0)

## Build & Run
```powershell
cd windows-wpf-companion
dotnet restore
dotnet run
```

## Pairing
1. Open **NEXORA SKY → Settings & Privacy** in your browser and generate a one-time Device Pairing Token.
2. Paste your server WebSocket URL (e.g. `wss://<your-app-host>/api/sky/ws`) and the Device Pairing Token.
3. Click **SKY ON · Start Cursor**. The topmost click-through **NEXORA ORBIT** cursor immediately appears above Windows applications and hides when you click **SKY OFF**.

## Authenticated Local Loopback Endpoint
Listens strictly on `http://127.0.0.1:47821/` and enforces constant-time `Authorization: Bearer <pairing-token>` authentication on every request (`/health`, action execution).
