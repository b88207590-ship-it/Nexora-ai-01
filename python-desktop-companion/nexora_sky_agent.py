#!/usr/bin/env python3
"""
NEXORA SKY — Windows Python Desktop Companion
Uses Windows UI Automation (when available on Windows) + native mouse/keyboard control.
Zero arbitrary AI-generated shell execution: strictly allowlisted apps and safe user paths.
Emits real normalized cursor telemetry (x, y, event, targetRect) back to NEXORA SKY on every OS action.
"""

from __future__ import annotations

import asyncio
import json
import os
import pathlib
import platform
import subprocess
import sys
import threading
import time
from typing import Any, Dict, Optional
from urllib.parse import urlparse

try:
    import websockets
except ImportError:
    websockets = None  # type: ignore

try:
    import pyautogui
    pyautogui.FAILSAFE = True  # Move mouse to top-left corner for emergency stop
except ImportError:
    pyautogui = None  # type: ignore

try:
    import uiautomation as auto  # Windows UI Automation
except ImportError:
    auto = None  # type: ignore

try:
    from pynput import keyboard as pynput_keyboard
except ImportError:
    pynput_keyboard = None  # type: ignore

try:
    from continuous_voice import ContinuousVoiceCapture
except ImportError:
    ContinuousVoiceCapture = None  # type: ignore

# Strict allowlist of desktop apps — zero shell execution.
ALLOWED_WINDOWS_APPS: Dict[str, list[str]] = {
    "chrome": ["chrome.exe", r"C:\Program Files\Google\Chrome\Application\chrome.exe"],
    "edge": ["msedge.exe", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"],
    "firefox": ["firefox.exe", r"C:\Program Files\Mozilla Firefox\firefox.exe"],
    "vscode": [
        "code.cmd",
        os.path.join(os.path.expanduser("~"), r"AppData\Local\Programs\Microsoft VS Code\Code.exe"),
    ],
    "explorer": ["explorer.exe"],
    "notepad": ["notepad.exe"],
    "calculator": ["calc.exe"],
    "paint": ["mspaint.exe"],
}


def screen_size() -> tuple[int, int]:
    if pyautogui is not None:
        sz = pyautogui.size()
        return max(1, int(sz.width)), max(1, int(sz.height))
    return 1920, 1080


def is_safe_url(raw: str) -> bool:
    try:
        parsed = urlparse(raw.strip())
        return parsed.scheme in ("http", "https") and bool(parsed.netloc)
    except Exception:
        return False


def is_safe_user_path(raw: str) -> pathlib.Path:
    home = pathlib.Path.home().resolve()
    clean = (raw or "").strip()
    if not clean or "\x00" in clean or ".." in clean:
        raise ValueError("Unsafe file path blocked.")
    candidate = pathlib.Path(clean)
    target = candidate.resolve() if candidate.is_absolute() else (home / candidate).resolve()
    if home not in target.parents and target != home:
        raise ValueError("File access restricted to your user home directory.")
    return target


def find_uia_element(query: str) -> Optional[Any]:
    """Locate a real Windows UI Automation element by Name or AutomationId."""
    if auto is None or not query:
        return None
    q = query.strip()
    try:
        root = auto.GetForegroundControl()
        if not root:
            return None
        for ctrl_type in ("ButtonControl", "HyperlinkControl", "EditControl", "MenuItemControl", "TextControl"):
            cls = getattr(auto, ctrl_type, None)
            if cls is None:
                continue
            el = getattr(root, ctrl_type)(SubName=q, searchDepth=6)
            if el.Exists(0.4, 0.1):
                return el
    except Exception:
        return None
    return None


def launch_or_focus_app(app_id: str) -> str:
    key = (app_id or "").strip().lower()
    if key == "settings" and platform.system() == "Windows":
        os.startfile("ms-settings:")  # type: ignore[attr-defined]
        return "Opened Windows Settings"
    candidates = ALLOWED_WINDOWS_APPS.get(key)
    if not candidates:
        raise ValueError(f'App "{app_id}" is not in the approved allowlist.')

    # Try bringing already-running window to foreground via UI Automation first
    if auto is not None:
        try:
            win = auto.WindowControl(SubName=key, searchDepth=1)
            if win.Exists(0.4, 0.1):
                win.SetActive()
                return f"Focused {key}"
        except Exception:
            pass

    for exe in candidates:
        if os.path.isabs(exe) and not os.path.exists(exe):
            continue
        subprocess.Popen([exe], shell=False)
        return f"Launched {key}"
    raise FileNotFoundError(f"Could not find {key} on this computer.")


def execute_step_sync(step: Dict[str, Any], emit_cursor) -> str:
    action = str(step.get("type", ""))
    w, h = screen_size()

    if action == "open_app":
        return launch_or_focus_app(str(step.get("app", "")))

    if action == "navigate_url":
        url = str(step.get("url", ""))
        if not is_safe_url(url):
            raise ValueError("Only http:// and https:// URLs are permitted.")
        import webbrowser
        webbrowser.open(url)
        return f"Opened {urlparse(url).netloc}"

    if action == "create_folder":
        target = is_safe_user_path(str(step.get("path", "")))
        target.mkdir(parents=True, exist_ok=True)
        return f"Created folder {target.name}"

    if action in ("move_mouse", "click", "double_click", "right_click", "click_element"):
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for native mouse control.")
        target_rect = None
        if action == "click_element" or step.get("selector") or step.get("text"):
            el = find_uia_element(str(step.get("selector") or step.get("text") or step.get("label") or ""))
            if el is not None:
                r = el.BoundingRectangle
                nx = max(0.0, min(1.0, (r.left + r.width() / 2) / w))
                ny = max(0.0, min(1.0, (r.top + r.height() / 2) / h))
                target_rect = {
                    "x": max(0.0, min(1.0, r.left / w)),
                    "y": max(0.0, min(1.0, r.top / h)),
                    "width": max(0.0, min(1.0, r.width() / w)),
                    "height": max(0.0, min(1.0, r.height() / h)),
                }
            else:
                nx = float(step.get("x", 0.5))
                ny = float(step.get("y", 0.5))
        else:
            nx = float(step.get("x", 0.5))
            ny = float(step.get("y", 0.5))

        nx = max(0.0, min(1.0, nx))
        ny = max(0.0, min(1.0, ny))
        event_kind = (
            "move" if action == "move_mouse"
            else "double_click" if action == "double_click"
            else "right_click" if action == "right_click"
            else "click"
        )
        emit_cursor(nx, ny, event_kind, str(step.get("label") or event_kind), target_rect)
        pyautogui.moveTo(int(nx * w), int(ny * h), duration=0.22)
        if action == "double_click":
            pyautogui.doubleClick()
        elif action == "right_click":
            pyautogui.rightClick()
        elif action in ("click", "click_element"):
            pyautogui.click()
        return f"Executed {action} at ({int(nx * 100)}%, {int(ny * 100)}%)"

    if action == "drag":
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for drag control.")
        x1 = max(0.0, min(1.0, float(step.get("x", 0.4))))
        y1 = max(0.0, min(1.0, float(step.get("y", 0.4))))
        x2 = max(0.0, min(1.0, float(step.get("toX", 0.6))))
        y2 = max(0.0, min(1.0, float(step.get("toY", 0.6))))
        emit_cursor(x1, y1, "drag", str(step.get("label") or "Dragging"), None)
        pyautogui.moveTo(int(x1 * w), int(y1 * h), duration=0.15)
        pyautogui.dragTo(int(x2 * w), int(y2 * h), duration=0.45, button="left")
        emit_cursor(x2, y2, "drag", "Released drag", None)
        return "Completed drag operation."

    if action == "scroll":
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for scroll control.")
        dy = float(step.get("deltaY", 400))
        cx, cy = pyautogui.position()
        emit_cursor(cx / w, cy / h, "scroll", "Scrolling down" if dy >= 0 else "Scrolling up", None)
        pyautogui.scroll(int(-dy))
        return "Scrolled down." if dy >= 0 else "Scrolled up."

    if action in ("type_text", "fill_input"):
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for keyboard control.")
        text = str(step.get("text", ""))[:500]
        cx, cy = pyautogui.position()
        emit_cursor(cx / w, cy / h, "type", "Typing text", None)
        pyautogui.write(text, interval=0.02)
        return "Typed text."

    if action == "go_back":
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for navigation shortcuts.")
        pyautogui.hotkey("alt", "left")
        return "Navigated back."

    raise ValueError(f'Unsupported action "{action}".')


async def run_agent(server_ws_url: str, device_token: str, enable_voice: bool = False, voice_lang: str = "en-IN") -> None:
    if websockets is None:
        raise SystemExit("Install dependencies first: pip install -r requirements.txt")

    stop_event = asyncio.Event()
    session_active = False
    voice_capture: Optional[Any] = None

    def stop_voice() -> None:
        nonlocal voice_capture
        if voice_capture is not None:
            voice_capture.stop()

    # Emergency Stop hotkey: Ctrl + Shift + Escape
    if pynput_keyboard is not None:
        def on_hotkey():
            stop_voice()
            stop_event.set()
        threading.Thread(
            target=lambda: pynput_keyboard.GlobalHotKeys({"<ctrl>+<shift>+<esc>": on_hotkey}).start(),
            daemon=True,
        ).start()

    sep = "&" if "?" in server_ws_url else "?"
    full_url = f"{server_ws_url}{sep}token={device_token}&role=desktop&os=Windows-Python&version=1.3.0"

    while not stop_event.is_set():
        try:
            async with websockets.connect(full_url) as ws:
                print("[NEXORA SKY] Connected to server.")

                async def send_json(payload: Dict[str, Any]) -> None:
                    await ws.send(json.dumps(payload))

                loop = asyncio.get_running_loop()

                def emit_cursor(x: float, y: float, event: str, label: str, target_rect: Optional[Dict[str, float]]):
                    asyncio.run_coroutine_threadsafe(
                        send_json({
                            "type": "cursor",
                            "x": x,
                            "y": y,
                            "active": True,
                            "event": event,
                            "label": label,
                            "targetRect": target_rect,
                        }),
                        loop,
                    )

                def emit_voice_command(command: str, language: str) -> None:
                    if not session_active or stop_event.is_set():
                        return
                    asyncio.run_coroutine_threadsafe(
                        send_json({
                            "type": "voice_command",
                            "command": command,
                            "language": language,
                        }),
                        loop,
                    )

                if enable_voice and ContinuousVoiceCapture is not None:
                    voice_capture = ContinuousVoiceCapture(
                        on_command=emit_voice_command,
                        language=voice_lang,
                    )

                async for raw in ws:
                    if stop_event.is_set():
                        stop_voice()
                        await send_json({"type": "manual_input"})
                        break
                    msg = json.loads(raw)
                    mtype = msg.get("type")
                    if mtype in ("session_start", "session_resume"):
                        session_active = True
                        if enable_voice and voice_capture is not None:
                            voice_capture.start()
                    elif mtype in ("session_pause", "session_stop", "emergency_stop"):
                        session_active = False
                        stop_voice()
                    elif mtype == "execute_action" and session_active:
                        step = msg.get("step", {})
                        try:
                            message = await asyncio.to_thread(execute_step_sync, step, emit_cursor)
                            await send_json({
                                "type": "action_result",
                                "taskId": msg.get("taskId"),
                                "stepId": step.get("id"),
                                "ok": True,
                                "message": message,
                            })
                        except Exception as exc:
                            await send_json({
                                "type": "action_result",
                                "taskId": msg.get("taskId"),
                                "stepId": step.get("id"),
                                "ok": False,
                                "message": str(exc)[:300],
                            })
        except Exception as exc:
            print(f"[NEXORA SKY] Reconnecting after error: {exc}")
            await asyncio.sleep(2.5)
        finally:
            stop_voice()


if __name__ == "__main__":
    ws_url = os.environ.get("NEXORA_SKY_SERVER_WS_URL", "").strip()
    token = os.environ.get("NEXORA_SKY_DEVICE_TOKEN", "").strip()
    enable_voice = "--voice" in sys.argv or os.environ.get("NEXORA_SKY_VOICE", "").strip() == "1"
    voice_lang = os.environ.get("NEXORA_SKY_VOICE_LANG", "en-IN").strip() or "en-IN"
    if not ws_url or not token:
        print("Set NEXORA_SKY_SERVER_WS_URL and NEXORA_SKY_DEVICE_TOKEN before running.")
        sys.exit(1)
    try:
        asyncio.run(run_agent(ws_url, token, enable_voice=enable_voice, voice_lang=voice_lang))
    except KeyboardInterrupt:
        print("\n[NEXORA SKY] Stopped.")
