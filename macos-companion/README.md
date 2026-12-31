# NEXORA SKY — Native macOS Companion

Uses **ScreenCaptureKit**, **AXUIElement (Accessibility)**, **CGEvent**, and a floating **NSPanel** for **NEXORA ORBIT**.

## Required macOS Permissions
macOS strictly gates system-wide screen perception and cursor control:
1. **System Settings → Privacy & Security → Screen Recording** — enable NEXORA SKY Companion.
2. **System Settings → Privacy & Security → Accessibility** — enable NEXORA SKY Companion for real mouse/keyboard control.
3. **System Settings → Privacy & Security → Microphone** — enable for voice activation.

Without these permissions, NEXORA SKY will report the exact missing permission and will never pretend an action succeeded.

## Security Boundaries
- Allowlisted app bundle IDs only (`Chrome`, `Safari`, `Finder`, `Notes`, `System Settings`, `VS Code`, `Terminal`).
- Zero arbitrary AI-generated shell execution.
- Idempotent `actionId` deduplication and explicit `action_ack` (`executing` / `verifying`) before reporting `action_result`.
- Connect using a one-time paired device token generated from NEXORA SKY Settings (`role=desktop&os=macOS-Swift`).
