#!/usr/bin/env python3
"""
NEXORA SKY — Floating Dynamic Island Overlay for Windows Desktop Companion.

Lightweight borderless always-on-top Tkinter pill styled in obsidian + dark-gold
with NEXORA Burgundy accents. Shows live state (idle, listening, thinking,
executing, speaking, completed, error), expands on click to show command text,
progress bar, Mute, and Stop buttons, and auto-minimizes after completion.
"""

from __future__ import annotations

import threading
from typing import Callable, Optional

try:
    import tkinter as tk
except ImportError:
    tk = None  # type: ignore


STATE_META = {
    "starting": ("Starting", "#D28B96"),
    "idle": ("NEXORA SKY", "#D28B96"),
    "wake_detected": ("Hey NEXORA", "#F1DDE0"),
    "listening": ("Listening", "#A64C61"),
    "thinking": ("Thinking", "#D28B96"),
    "executing": ("Executing", "#A64C61"),
    "speaking": ("Speaking", "#F1DDE0"),
    "paused": ("Paused", "#702B40"),
    "completed": ("Completed", "#F1DDE0"),
    "error": ("Attention", "#A64C61"),
}


class FloatingDynamicIsland:
    """Thread-safe floating Dynamic Island pill for Windows / desktop."""

    def __init__(
        self,
        on_toggle_mute: Optional[Callable[[bool], None]] = None,
        on_stop: Optional[Callable[[], None]] = None,
    ) -> None:
        self._on_toggle_mute = on_toggle_mute
        self._on_stop = on_stop
        self._thread: Optional[threading.Thread] = None
        self._root: Optional["tk.Tk"] = None
        self._expanded = False
        self._muted = False
        self._collapse_job: Optional[str] = None
        self._ready = threading.Event()

        self._dot: Optional["tk.Canvas"] = None
        self._title_lbl: Optional["tk.Label"] = None
        self._detail_lbl: Optional["tk.Label"] = None
        self._progress_bg: Optional["tk.Canvas"] = None
        self._panel: Optional["tk.Frame"] = None
        self._mute_btn: Optional["tk.Button"] = None

    @staticmethod
    def is_available() -> bool:
        return tk is not None

    def start(self) -> bool:
        if tk is None:
            print("[NEXORA SKY Island] Tkinter unavailable; skipping desktop Dynamic Island.")
            return False
        if self._thread is not None and self._thread.is_alive():
            return True
        self._thread = threading.Thread(target=self._run_ui, name="nexora-sky-island", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=2.0)
        return self._root is not None

    def stop(self) -> None:
        root = self._root
        if root is not None:
            try:
                root.after(0, root.destroy)
            except Exception:
                pass
        self._root = None

    def show(self) -> None:
        root = self._root
        if root is not None:
            root.after(0, root.deiconify)

    def update_state(self, state: str, message: str = "", progress: int = -1) -> None:
        root = self._root
        if root is None:
            return

        def _apply() -> None:
            label, color = STATE_META.get(state.lower(), STATE_META["idle"])
            if self._title_lbl is not None:
                self._title_lbl.config(text=label)
            if self._dot is not None:
                self._dot.itemconfig("dot", fill=color)
            if self._detail_lbl is not None and message:
                self._detail_lbl.config(text=message[:120])
            if self._progress_bg is not None:
                self._progress_bg.delete("bar")
                if progress >= 0:
                    clamped = max(0, min(100, progress))
                    w = max(1, int(self._progress_bg.winfo_width() or 220))
                    fill_w = int(w * (clamped / 100.0))
                    self._progress_bg.create_rectangle(0, 0, fill_w, 4, fill="#A64C61", width=0, tags="bar")
            if state.lower() in ("completed", "idle"):
                self._schedule_collapse(2600)

        try:
            root.after(0, _apply)
        except Exception:
            pass

    def _schedule_collapse(self, delay_ms: int) -> None:
        if self._root is None:
            return
        if self._collapse_job is not None:
            try:
                self._root.after_cancel(self._collapse_job)
            except Exception:
                pass
        self._collapse_job = self._root.after(delay_ms, lambda: self._set_expanded(False))

    def _set_expanded(self, expand: bool) -> None:
        self._expanded = expand
        if self._panel is None or self._root is None:
            return
        if expand:
            self._panel.pack(fill="x", padx=12, pady=(4, 10))
            self._schedule_collapse(6500)
        else:
            self._panel.pack_forget()
        self._position_top_center()

    def _position_top_center(self) -> None:
        if self._root is None:
            return
        self._root.update_idletasks()
        sw = self._root.winfo_screenwidth()
        w = self._root.winfo_reqwidth()
        x = max(0, (sw - w) // 2)
        self._root.geometry(f"+{x}+18")

    def _toggle_mute(self) -> None:
        self._muted = not self._muted
        if self._mute_btn is not None:
            self._mute_btn.config(text="Unmute" if self._muted else "Mute")
        if self._on_toggle_mute is not None:
            self._on_toggle_mute(self._muted)

    def _handle_stop(self) -> None:
        if self._on_stop is not None:
            self._on_stop()

    def _run_ui(self) -> None:
        if tk is None:
            self._ready.set()
            return
        root = tk.Tk()
        root.title("NEXORA SKY")
        root.overrideredirect(True)
        root.attributes("-topmost", True)
        try:
            root.attributes("-alpha", 0.94)
        except Exception:
            pass
        root.configure(bg="#1D1015", highlightbackground="#A64C61", highlightthickness=1)

        header = tk.Frame(root, bg="#1D1015", padx=14, pady=8, cursor="hand2")
        header.pack(fill="x")

        dot = tk.Canvas(header, width=10, height=10, bg="#1D1015", highlightthickness=0)
        dot.create_oval(1, 1, 9, 9, fill="#A64C61", outline="", tags="dot")
        dot.pack(side="left", padx=(0, 8))

        title = tk.Label(
            header,
            text="NEXORA SKY",
            bg="#1D1015",
            fg="#F1DDE0",
            font=("Segoe UI", 9, "bold"),
        )
        title.pack(side="left")

        panel = tk.Frame(root, bg="#1D1015")
        detail = tk.Label(
            panel,
            text='Say "Hey NEXORA" or manage active tasks.',
            bg="#1D1015",
            fg="#D28B96",
            font=("Segoe UI", 8),
            wraplength=240,
            justify="left",
        )
        detail.pack(anchor="w", pady=(0, 6))

        progress_bg = tk.Canvas(panel, width=240, height=4, bg="#421B29", highlightthickness=0)
        progress_bg.pack(fill="x", pady=(0, 8))

        btn_row = tk.Frame(panel, bg="#1D1015")
        btn_row.pack(fill="x")

        mute_btn = tk.Button(
            btn_row,
            text="Mute",
            command=self._toggle_mute,
            bg="#421B29",
            fg="#F1DDE0",
            relief="flat",
            font=("Segoe UI", 8),
            padx=10,
            pady=3,
        )
        mute_btn.pack(side="left")

        stop_btn = tk.Button(
            btn_row,
            text="Stop",
            command=self._handle_stop,
            bg="#A64C61",
            fg="#F1DDE0",
            relief="flat",
            font=("Segoe UI", 8, "bold"),
            padx=12,
            pady=3,
        )
        stop_btn.pack(side="right")

        drag_state = {"x": 0, "y": 0, "moved": False}

        def on_press(evt) -> None:
            drag_state["x"] = evt.x_root - root.winfo_x()
            drag_state["y"] = evt.y_root - root.winfo_y()
            drag_state["moved"] = False

        def on_drag(evt) -> None:
            nx = max(0, evt.x_root - drag_state["x"])
            ny = max(0, evt.y_root - drag_state["y"])
            drag_state["moved"] = True
            root.geometry(f"+{nx}+{ny}")

        def on_release(_evt=None) -> None:
            if not drag_state["moved"]:
                self._set_expanded(not self._expanded)

        for widget in (header, dot, title):
            widget.bind("<ButtonPress-1>", on_press)
            widget.bind("<B1-Motion>", on_drag)
            widget.bind("<ButtonRelease-1>", on_release)

        self._root = root
        self._dot = dot
        self._title_lbl = title
        self._detail_lbl = detail
        self._progress_bg = progress_bg
        self._panel = panel
        self._mute_btn = mute_btn
        self._position_top_center()
        self._ready.set()

        try:
            root.mainloop()
        finally:
            self._root = None
