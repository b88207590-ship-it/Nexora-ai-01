# NEXORA SKY CONNECTOR — Chrome Extension (Manifest V3)

Connects your Google Chrome browser directly to your authorized **NEXORA SKY** session for:
- Real tab control (`new_tab`, `switch_tab`, `close_tab` with confirmation, `get_active_tab`)
- Safe `http://` / `https://` navigation & Google Search
- Verified in-page clicking, form filling, and scrolling on permitted tabs
- Live **Burgundy + Rose Gold AI Mouse Cursor** overlay synced with real coordinates (never hides your physical cursor)

## Install in Google Chrome
1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this `chrome-extension/` folder.
4. In **NEXORA AI → NEXORA SKY**, click **Pair Device**, choose **Chrome Extension**, and copy the one-time `nsky_...` pairing token.
5. Click the **NEXORA SKY CONNECTOR** icon in Chrome's toolbar, enter:
   - **Server WebSocket URL**: `wss://<YOUR_APP_HOST>/api/sky/companion`
   - **Pairing Token**: `nsky_...`
6. Click **Connect**. The **Chrome Extension** status inside NEXORA AI will switch to **Connected**.
