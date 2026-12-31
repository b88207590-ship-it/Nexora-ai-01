# NEXORA SKY — iPhone / iOS Integration

Uses officially supported Apple platform APIs:
- **App Intents & Apple Shortcuts** (`NexoraAppIntents.swift`) to launch commands via Siri or Action Button.
- **Live Activities & Dynamic Island** (`NexoraLiveActivity.swift`) to display active task state when a session is running.
- **URL Scheme / Deep Link** (`/?sky=1&cmd=YOUR_COMMAND`) connecting directly to the NEXORA SKY backend.

## Honest iOS Platform Boundaries
Apple iOS does **not** permit third-party apps or web apps to provide:
- A permanent floating overlay above arbitrary third-party apps.
- Unrestricted system-wide mouse cursor control over other apps.
- Desktop Chrome Manifest V3 extensions inside iOS Safari or iOS Chrome.
- Always-on background wake-word listening after the app is suspended or terminated by iOS.
