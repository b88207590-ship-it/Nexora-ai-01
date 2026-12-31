# NEXORA SKY — Android Companion Architecture

This folder provides the **Android Kotlin companion skeleton** for connecting an Android phone to **NEXORA SKY**:
- `AndroidManifest.xml` — explicit `RECORD_AUDIO`, `FOREGROUND_SERVICE_MICROPHONE`, `BIND_ACCESSIBILITY_SERVICE`, `SYSTEM_ALERT_WINDOW`, and `FOREGROUND_SERVICE_MEDIA_PROJECTION` permissions (`foregroundServiceType="microphone|specialUse"`).
- `NexoraWakeWordEngine.kt` — lightweight on-device `"Hey NEXORA"` wake-word matcher (English, Telugu, Hindi) with zero continuous cloud audio streaming for wake-word detection and a pluggable `OfflineKeywordProvider` hook for Porcupine/Vosk.
- `NexoraDynamicIslandOverlayService.kt` — native `SYSTEM_ALERT_WINDOW` floating Dynamic Island pill anchored at top center with expandable command/progress panel, Mute, and Stop buttons.
- `NexoraContinuousVoiceService.kt` — user-authorized continuous Android `SpeechRecognizer` loop (`NexoraContinuousVoiceListener`) with automatic restart on recoverable errors, duplicate suppression (`2.5s`), Telugu/English/Hindi locale support, and immediate `SKY OFF` teardown. Never restarts silently if `RECORD_AUDIO` permission is denied or revoked.
- `NexoraForegroundService.kt` — persistent foreground service with notification, optional wake-word gating (`EXTRA_WAKE_WORD`), Dynamic Island overlay sync, and instant **SKY OFF** stop button (`ACTION_STOP`), releasing microphone capture, retry timers, overlay cursor, and WebSocket immediately.
- `NexoraAccessibilityService.kt` — allowlisted app launcher (`chrome`, `youtube`, `instagram`, `whatsapp`, `gmail`, `maps`, `settings`, `camera`, `spotify`), `openPlayStoreSearch(appName)` (`market://search?q=...` + HTTPS fallback for normal user-approved install), `openWhatsAppDraft(text, phone)` (pre-filled draft only — never bypasses WhatsApp confirmation), tap, drag, scroll, typing, and back gestures.
- `NexoraOverlayCursorService.kt` — Burgundy + Rose Gold floating cursor overlay synchronized with real Android actions.
- `NexoraSkyBridgeClient.kt` — OkHttp WebSocket client connecting to `/api/sky/companion?role=android` (including `sendVoiceCommand(...)` for continuous background voice forwarding).
- `NexoraScreenCaptureService.kt` — optional foreground MediaProjection service skeleton for live screen preview.

> **Important**: This is a Kotlin source architecture blueprint (not a pre-built APK). To run it on a real Android phone:
> 1. Open/import these files into an **Android Studio** Kotlin project (add `com.squareup.okhttp3:okhttp:4.12.0`).
> 2. Add `res/xml/nexora_accessibility_service.xml` and a minimal pairing Activity storing `serverWsUrl` + `nsky_...` token.
> 3. Request **runtime permissions** when the user taps **SKY ON**:
>    - `RECORD_AUDIO` (Microphone — required for continuous voice listening and wake word)
>    - `POST_NOTIFICATIONS` (Android 13+ — required for persistent foreground notification)
>    - `SYSTEM_ALERT_WINDOW` (Display over other apps — required for floating AI cursor & Dynamic Island pill)
>    - **Accessibility Service → NEXORA SKY Companion** (required for taps, scrolls, and app switching)
>    - **MediaProjection** (optional — only when screen preview is needed)
> 4. **Optional offline acoustic wake word**: plug Picovoice Porcupine or Vosk into `OfflineKeywordProvider` for true lock-screen / offline acoustic wake-word detection without streaming microphone audio to any cloud server.
> 5. **Battery optimization (recommended for uninterrupted background listening)**:
>    - Open **Settings → Apps → NEXORA SKY → Battery → Unrestricted** (on Samsung/Xiaomi/OnePlus/Vivo, also allow background autostart/disable aggressive app killing so Android does not suspend the microphone foreground service while YouTube, Instagram, or Chrome is open).
> 6. Tap **SKY OFF** inside the app, the Dynamic Island overlay, or the persistent notification at any time to immediately stop microphone listening, retry timers, overlay cursor, Dynamic Island, and automation.
