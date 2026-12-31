#!/usr/bin/env python3
"""
NEXORA SKY — Optional Windows System Tray Companion.

Requires optional packages:
    pip install pystray pillow

Menu items:
- SKY ON
- SKY OFF
- Wake Word ON / OFF
- Show Dynamic Island
- Quit
"""

from __future__ import annotations

import threading
from typing import Callable, Optional

try:
    import pystray  # type: ignore
    from PIL import Image, ImageDraw  # type: ignore
except ImportError:
    pystray = None  # type: ignore
    Image = None  # type: ignore
    ImageDraw = None  # type: ignore


def _create_icon_image(active: bool = True):
    img = Image.new("RGBA", (64, 64), (29, 16, 21, 255))
    draw = ImageDraw.Draw(img)
    ring_color = (210, 139, 150, 255) if active else (112, 43, 64, 220)
    fill_color = (166, 76, 97, 255) if active else (66, 27, 41, 255)
    draw.ellipse((6, 6, 58, 58), outline=ring_color, width=4, fill=fill_color)
    draw.ellipse((24, 24, 40, 40), fill=(241, 221, 224, 255))
    return img


class TrayCompanion:
    """Optional background system-tray controller for NEXORA SKY on Windows."""

    def __init__(
        self,
        on_sky_on: Callable[[], None],
        on_sky_off: Callable[[], None],
        on_toggle_wake_word: Callable[[bool], None],
        on_show_island: Callable[[], None],
        on_quit: Callable[[], None],
        initial_wake_word: bool = False,
    ) -> None:
        self._on_sky_on = on_sky_on
        self._on_sky_off = on_sky_off
        self._on_toggle_wake_word = on_toggle_wake_word
        self._on_show_island = on_show_island
        self._on_quit = on_quit
        self._wake_word = initial_wake_word
        self._icon: Optional[object] = None
        self._thread: Optional[threading.Thread] = None

    @staticmethod
    def is_available() -> bool:
        return pystray is not None and Image is not None and ImageDraw is not None

    def start(self) -> bool:
        if not self.is_available():
            print("[NEXORA SKY Tray] Optional pystray package not installed; skipping tray icon.")
            return False

        def toggle_wake(_icon, _item) -> None:
            self._wake_word = not self._wake_word
            self._on_toggle_wake_word(self._wake_word)

        def quit_app(icon, _item) -> None:
            try:
                icon.stop()
            finally:
                self._on_quit()

        menu = pystray.Menu(
            pystray.MenuItem("SKY ON", lambda _i, _m: self._on_sky_on()),
            pystray.MenuItem("SKY OFF", lambda _i, _m: self._on_sky_off()),
            pystray.MenuItem(
                "Wake Word (Hey NEXORA)",
                toggle_wake,
                checked=lambda _item: self._wake_word,
            ),
            pystray.MenuItem("Show Dynamic Island", lambda _i, _m: self._on_show_island()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Quit", quit_app),
        )
        icon = pystray.Icon("nexora_sky", _create_icon_image(True), "NEXORA SKY", menu)
        self._icon = icon
        self._thread = threading.Thread(target=icon.run, name="nexora-sky-tray", daemon=True)
        self._thread.start()
        return True

    def stop(self) -> None:
        if self._icon is not None:
            try:
                self._icon.stop()  # type: ignore[attr-defined]
            except Exception:
                pass
            self._icon = None
