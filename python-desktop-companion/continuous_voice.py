#!/usr/bin/env python3
"""
NEXORA SKY — Persistent Continuous Voice Capture for Windows Desktop Companion.

Runs in its own daemon thread, completely decoupled from browser tabs and Chrome
Extension service workers, so continuous voice listening survives tab switches,
app launches (Chrome, YouTube, VS Code, etc.), and temporary audio hiccups.

Optional dependencies (only required when continuous desktop mic capture is enabled):
    pip install SpeechRecognition pyaudio
"""

from __future__ import annotations

import threading
import time
from typing import Callable, Optional

try:
    import speech_recognition as sr  # type: ignore
except ImportError:
    sr = None  # type: ignore


def _normalize(text: str) -> str:
    return " ".join((text or "").strip().lower().split())


class ContinuousVoiceCapture:
    """
    Thread-safe continuous microphone listener with:
    - Single active capture loop guard
    - Duplicate consecutive transcript suppression (dedupe_window_s)
    - Capped exponential backoff on transient errors
    - Instant stop_event shutdown (SKY OFF override)
    - Zero silent retries if microphone hardware or audio libs are unavailable
    """

    def __init__(
        self,
        on_command: Callable[[str, str], None],
        language: str = "en-IN",
        dedupe_window_s: float = 2.5,
        base_backoff_s: float = 0.3,
        max_backoff_s: float = 4.0,
    ) -> None:
        self._on_command = on_command
        self._language = language.strip() or "en-IN"
        self._dedupe_window_s = dedupe_window_s
        self._base_backoff_s = base_backoff_s
        self._max_backoff_s = max_backoff_s

        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._lock = threading.Lock()
        self._retry_attempt = 0
        self._last_normalized = ""
        self._last_at = 0.0

    @staticmethod
    def is_available() -> bool:
        return sr is not None

    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive() and not self._stop_event.is_set()

    def start(self) -> bool:
        with self._lock:
            if self.is_running():
                return True
            if sr is None:
                print(
                    "[NEXORA SKY Voice] Optional voice libraries not installed. "
                    "Install SpeechRecognition + pyaudio to enable persistent desktop mic capture."
                )
                return False
            self._stop_event.clear()
            self._retry_attempt = 0
            self._thread = threading.Thread(
                target=self._listen_loop,
                name="nexora-sky-continuous-voice",
                daemon=True,
            )
            self._thread.start()
            return True

    def stop(self) -> None:
        """Immediate SKY OFF override: halts listening loop and clears dedupe state."""
        with self._lock:
            self._stop_event.set()
            self._retry_attempt = 0
            self._last_normalized = ""
            self._last_at = 0.0
            thread = self._thread
            self._thread = None
        if thread is not None and thread.is_alive():
            thread.join(timeout=1.5)

    def _is_duplicate(self, text: str) -> bool:
        norm = _normalize(text)
        if not norm:
            return True
        now = time.monotonic()
        return norm == self._last_normalized and (now - self._last_at) < self._dedupe_window_s

    def _record_final(self, text: str) -> None:
        self._last_normalized = _normalize(text)
        self._last_at = time.monotonic()

    def _next_backoff(self) -> float:
        exp = min(self._retry_attempt, 5)
        self._retry_attempt += 1
        return min(self._max_backoff_s, self._base_backoff_s * (2 ** exp))

    def _listen_loop(self) -> None:
        if sr is None:
            return
        recognizer = sr.Recognizer()
        recognizer.dynamic_energy_threshold = True
        recognizer.pause_threshold = 0.7

        try:
            microphone = sr.Microphone()
        except Exception as exc:
            print(f"[NEXORA SKY Voice] Microphone unavailable (check OS permission): {exc}")
            return

        with microphone as source:
            try:
                recognizer.adjust_for_ambient_noise(source, duration=0.6)
            except Exception:
                pass

            print(f"[NEXORA SKY Voice] Continuous listening active ({self._language}).")
            while not self._stop_event.is_set():
                try:
                    audio = recognizer.listen(source, timeout=1.5, phrase_time_limit=12.0)
                except Exception as exc:
                    # WaitTimeoutError is expected during silence — keep listening immediately.
                    if exc.__class__.__name__ == "WaitTimeoutError":
                        continue
                    if self._stop_event.is_set():
                        break
                    delay = self._next_backoff()
                    print(f"[NEXORA SKY Voice] Recovering mic capture in {delay:.1f}s: {exc}")
                    self._stop_event.wait(delay)
                    continue

                if self._stop_event.is_set():
                    break

                try:
                    text = recognizer.recognize_google(audio, language=self._language)
                except Exception as exc:
                    # UnknownValueError = unintelligible noise; continue listening right away.
                    if exc.__class__.__name__ == "UnknownValueError":
                        continue
                    if self._stop_event.is_set():
                        break
                    delay = self._next_backoff()
                    print(f"[NEXORA SKY Voice] Recovering recognition in {delay:.1f}s: {exc}")
                    self._stop_event.wait(delay)
                    continue

                self._retry_attempt = 0
                cleaned = (text or "").strip()
                if cleaned and not self._is_duplicate(cleaned):
                    self._record_final(cleaned)
                    print(f"[NEXORA SKY Voice] Heard: {cleaned}")
                    try:
                        self._on_command(cleaned, self._language)
                    except Exception as exc:
                        print(f"[NEXORA SKY Voice] Callback error (continuing): {exc}")

        print("[NEXORA SKY Voice] Continuous listening stopped.")
