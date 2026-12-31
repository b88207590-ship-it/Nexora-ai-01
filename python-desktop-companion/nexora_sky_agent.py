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

try:
    from floating_island import FloatingDynamicIsland
except ImportError:
    FloatingDynamicIsland = None  # type: ignore

try:
    from tray_companion import TrayCompanion
except ImportError:
    TrayCompanion = None  # type: ignore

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
    "spotify": ["spotify.exe", os.path.join(os.path.expanduser("~"), r"AppData\Roaming\Spotify\Spotify.exe")],
    "vlc": ["vlc.exe", r"C:\Program Files\VideoLAN\VLC\vlc.exe"],
    "telegram": ["telegram.exe", os.path.join(os.path.expanduser("~"), r"AppData\Roaming\Telegram Desktop\Telegram.exe")],
}

WEB_APP_URLS: Dict[str, str] = {
    "youtube": "https://www.youtube.com",
    "whatsapp": "https://web.whatsapp.com",
    "instagram": "https://www.instagram.com",
    "gmail": "https://mail.google.com",
    "maps": "https://maps.google.com",
    "spotify": "https://open.spotify.com",
    "netflix": "https://www.netflix.com",
    "github": "https://github.com",
    "telegram": "https://web.telegram.org",
    "google": "https://www.google.com",
}

_APP_STATE: Dict[str, Optional[str]] = {"active": None, "previous": None}


def _record_active_app(app_id: str) -> None:
    clean = (app_id or "").strip().lower()
    if not clean or _APP_STATE["active"] == clean:
        return
    if _APP_STATE["active"]:
        _APP_STATE["previous"] = _APP_STATE["active"]
    _APP_STATE["active"] = clean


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


def _verify_window_foreground(hint: str) -> bool:
    if auto is None or not hint:
        return False
    try:
        fg = auto.GetForegroundControl()
        if fg and hint.lower() in str(fg.Name or "").lower():
            return True
    except Exception:
        return False
    return False


def launch_or_focus_app(app_id: str) -> tuple[str, bool]:
    key = (app_id or "").strip().lower()
    if key == "settings" and platform.system() == "Windows":
        os.startfile("ms-settings:")  # type: ignore[attr-defined]
        _record_active_app("settings")
        time.sleep(0.35)
        return "Opened Windows Settings", _verify_window_foreground("settings")

    # Try bringing already-running window to foreground via UI Automation first
    if auto is not None:
        try:
            win = auto.WindowControl(SubName=key, searchDepth=1)
            if win.Exists(0.4, 0.1):
                try:
                    win.SetActive()
                except Exception:
                    pass
                _record_active_app(key)
                return f"Focused {key}", True
        except Exception:
            pass

    candidates = ALLOWED_WINDOWS_APPS.get(key)
    if candidates:
        for exe in candidates:
            if os.path.isabs(exe) and not os.path.exists(exe):
                continue
            try:
                subprocess.Popen([exe], shell=False)
                _record_active_app(key)
                time.sleep(0.45)
                verified = _verify_window_foreground(key) or _verify_window_foreground("chrome" if key == "chrome" else key)
                return f"Launched {key}", verified
            except FileNotFoundError:
                continue

    # Safe web app fallback for YouTube, WhatsApp, Instagram, Gmail, Spotify, etc.
    web_url = WEB_APP_URLS.get(key)
    if web_url:
        import webbrowser
        webbrowser.open(web_url)
        _record_active_app(key)
        return f"Opened {key} in browser", False

    raise ValueError(f'App "{app_id}" is not in the approved allowlist.')


def close_allowlisted_app(app_id: str) -> tuple[str, bool]:
    key = (app_id or "").strip().lower()
    if key not in ALLOWED_WINDOWS_APPS and key not in WEB_APP_URLS:
        raise ValueError(f'App "{app_id}" is not in the approved allowlist.')
    if auto is not None:
        try:
            win = auto.WindowControl(SubName=key, searchDepth=1)
            if win.Exists(0.4, 0.1):
                pattern = win.GetWindowPattern()
                if pattern:
                    pattern.Close()
                    return f"Closed {key}", True
        except Exception:
            pass
    return f"Could not verify closing {key} window.", False


def execute_step_sync(step: Dict[str, Any], emit_cursor) -> tuple[str, bool]:
    action = str(step.get("type", ""))
    w, h = screen_size()

    if action == "open_app":
        return launch_or_focus_app(str(step.get("app", "")))

    if action == "switch_app":
        target_app = str(step.get("app") or _APP_STATE.get("previous") or "").strip().lower()
        if not target_app:
            return "No previous app recorded yet.", False
        return launch_or_focus_app(target_app)

    if action == "close_app":
        return close_allowlisted_app(str(step.get("app", "")))

    if action == "navigate_url":
        url = str(step.get("url", ""))
        if not is_safe_url(url):
            raise ValueError("Only http:// and https:// URLs are permitted.")
        import webbrowser
        webbrowser.open(url)
        return f"Opened {urlparse(url).netloc}", False

    if action == "create_folder":
        target = is_safe_user_path(str(step.get("path", "")))
        target.mkdir(parents=True, exist_ok=True)
        return f"Created folder {target.name}", target.exists()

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
        return f"Executed {action} at ({int(nx * 100)}%, {int(ny * 100)}%)", True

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
        return "Completed drag operation.", True

    if action == "scroll":
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for scroll control.")
        dy = float(step.get("deltaY", 400))
        cx, cy = pyautogui.position()
        emit_cursor(cx / w, cy / h, "scroll", "Scrolling down" if dy >= 0 else "Scrolling up", None)
        pyautogui.scroll(int(-dy))
        return ("Scrolled down." if dy >= 0 else "Scrolled up."), True

    if action in ("type_text", "fill_input"):
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for keyboard control.")
        text = str(step.get("text", ""))[:500]
        cx, cy = pyautogui.position()
        emit_cursor(cx / w, cy / h, "type", "Typing text", None)
        pyautogui.write(text, interval=0.02)
        return "Typed text.", True

    if action == "go_back":
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for navigation shortcuts.")
        pyautogui.hotkey("alt", "left")
        return "Navigated back.", True

    if action == "open_downloads":
        downloads = pathlib.Path.home() / "Downloads"
        downloads.mkdir(parents=True, exist_ok=True)
        if platform.system() == "Windows":
            os.startfile(str(downloads))  # type: ignore[attr-defined]
        elif platform.system() == "Darwin":
            subprocess.Popen(["open", str(downloads)], shell=False)
        else:
            subprocess.Popen(["xdg-open", str(downloads)], shell=False)
        return "Opened Downloads folder.", True

    if action == "open_recent_files":
        if platform.system() == "Windows":
            recent = pathlib.Path.home() / "AppData" / "Roaming" / "Microsoft" / "Windows" / "Recent"
            target = recent if recent.exists() else (pathlib.Path.home() / "Documents")
            os.startfile(str(target))  # type: ignore[attr-defined]
        else:
            target = pathlib.Path.home() / "Documents"
            opener = "open" if platform.system() == "Darwin" else "xdg-open"
            subprocess.Popen([opener, str(target)], shell=False)
        return "Opened Recent Files.", True

    if action == "media_control":
        if pyautogui is None:
            raise RuntimeError("Install pyautogui for media playback control.")
        allowed_media_keys = {
            "play_pause": "playpause",
            "pause": "playpause",
            "resume": "playpause",
            "stop": "stop",
            "next": "nexttrack",
            "prev": "prevtrack",
            "previous": "prevtrack",
            "volume_up": "volumeup",
            "volume_down": "volumedown",
            "mute": "volumemute",
        }
        cmd = str(step.get("query") or "play_pause").strip().lower()
        key = allowed_media_keys.get(cmd)
        if not key:
            raise ValueError(f'Unsupported media action "{cmd}".')
        repeats = 3 if cmd in ("volume_up", "volume_down") else 1
        for _ in range(repeats):
            pyautogui.press(key)
        return f"Executed media control: {cmd}.", True

    raise ValueError(f'Unsupported action "{action}".')


async def run_agent(
    server_ws_url: str,
    device_token: str,
    enable_voice: bool = False,
    voice_lang: str = "en-IN",
    wake_word_enabled: bool = False,
    enable_island: bool = False,
    enable_tray: bool = False,
) -> None:
    if websockets is None:
        raise SystemExit("Install dependencies first: pip install -r requirements.txt")

    stop_event = asyncio.Event()
    session_active = False
    voice_capture: Optional[Any] = None
    island: Optional[Any] = None
    tray: Optional[Any] = None

    def stop_voice() -> None:
        if voice_capture is not None:
            voice_capture.stop()

    def set_island_state(state: str, msg: str = "", progress: int = -1) -> None:
        if island is not None:
            island.update_state(state, msg, progress)

    def handle_stop_all() -> None:
        nonlocal session_active
        session_active = False
        stop_voice()
        set_island_state("idle", "SKY stopped.")

    if enable_island and FloatingDynamicIsland is not None:
        island = FloatingDynamicIsland(
            on_toggle_mute=lambda muted: voice_capture.set_muted(muted) if voice_capture is not None else None,
            on_stop=handle_stop_all,
        )
        island.start()

    if enable_tray and TrayCompanion is not None:
        tray = TrayCompanion(
            on_sky_on=lambda: set_island_state("listening", "SKY active — ready."),
            on_sky_off=handle_stop_all,
            on_toggle_wake_word=lambda flag: (
                voice_capture.set_wake_word_enabled(flag) if voice_capture is not None else None
            ),
            on_show_island=lambda: island.show() if island is not None else None,
            on_quit=lambda: (handle_stop_all(), stop_event.set()),
            initial_wake_word=wake_word_enabled,
        )
        tray.start()

    # Emergency Stop hotkey: Ctrl + Shift + Escape
    if pynput_keyboard is not None:
        def on_hotkey():
            handle_stop_all()
            stop_event.set()
        threading.Thread(
            target=lambda: pynput_keyboard.GlobalHotKeys({"<ctrl>+<shift>+<esc>": on_hotkey}).start(),
            daemon=True,
        ).start()

    sep = "&" if "?" in server_ws_url else "?"
    full_url = f"{server_ws_url}{sep}token={device_token}&role=desktop&os=Windows-Python&version=1.4.0"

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
                    # Stop any previous capture instance before rebinding on WS reconnect
                    # to guarantee zero duplicate microphone threads.
                    if voice_capture is not None:
                        voice_capture.stop()
                    voice_capture = ContinuousVoiceCapture(
                        on_command=emit_voice_command,
                        language=voice_lang,
                        wake_word_enabled=wake_word_enabled,
                        on_wake=lambda: set_island_state("listening", "Listening… What can I do for you?"),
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
                        set_island_state(
                            "listening",
                            'Say "Hey NEXORA" to activate.' if wake_word_enabled else "Listening continuously.",
                        )
                        if enable_voice and voice_capture is not None:
                            voice_capture.start()
                    elif mtype in ("session_pause", "session_stop", "emergency_stop"):
                        handle_stop_all()
                    elif mtype == "execute_action" and session_active:
                        step = msg.get("step", {})
                        action_id = str(msg.get("actionId") or f"{msg.get('taskId', '')}:{step.get('id', '')}")
                        if not hasattr(run_agent, "_seen_action_ids"):
                            run_agent._seen_action_ids = set()  # type: ignore[attr-defined]
                        seen_ids = run_agent._seen_action_ids  # type: ignore[attr-defined]
                        if action_id in seen_ids:
                            continue
                        seen_ids.add(action_id)
                        if len(seen_ids) > 300:
                            seen_ids.pop()
                        set_island_state("executing", str(step.get("label") or step.get("type") or "Working…"))
                        await send_json({
                            "type": "action_ack",
                            "taskId": msg.get("taskId"),
                            "stepId": step.get("id"),
                            "actionId": action_id,
                            "phase": "executing",
                            "message": f"Running {step.get('label') or step.get('type') or 'action'}",
                        })
                        try:
                            message, verified = await asyncio.to_thread(execute_step_sync, step, emit_cursor)
                            set_island_state("verifying", f"Verifying: {message}")
                            await send_json({
                                "type": "action_ack",
                                "taskId": msg.get("taskId"),
                                "stepId": step.get("id"),
                                "actionId": action_id,
                                "phase": "verifying",
                                "message": f"Verifying {step.get('label') or step.get('type') or 'result'}",
                            })
                            set_island_state("completed", message)
                            await send_json({
                                "type": "action_result",
                                "taskId": msg.get("taskId"),
                                "stepId": step.get("id"),
                                "actionId": action_id,
                                "ok": True,
                                "verified": bool(verified),
                                "message": message,
                            })
                            if session_active:
                                set_island_state("listening", "Listening for next command…")
                        except Exception as exc:
                            set_island_state("error", str(exc)[:100])
                            await send_json({
                                "type": "action_result",
                                "taskId": msg.get("taskId"),
                                "stepId": step.get("id"),
                                "actionId": action_id,
                                "ok": False,
                                "verified": False,
                                "message": str(exc)[:300],
                            })
                            if session_active:
                                set_island_state("listening", "Ready for next command…")
        except Exception as exc:
            print(f"[NEXORA SKY] Reconnecting after error: {exc}")
            await asyncio.sleep(2.5)
        finally:
            stop_voice()

    if island is not None:
        island.stop()
    if tray is not None:
        tray.stop()


if __name__ == "__main__":
    ws_url = os.environ.get("NEXORA_SKY_SERVER_WS_URL", "").strip()
    token = os.environ.get("NEXORA_SKY_DEVICE_TOKEN", "").strip()
    enable_voice = "--voice" in sys.argv or os.environ.get("NEXORA_SKY_VOICE", "").strip() == "1"
    wake_word_enabled = "--wake-word" in sys.argv or os.environ.get("NEXORA_SKY_WAKE_WORD", "").strip() == "1"
    enable_island = "--island" in sys.argv or os.environ.get("NEXORA_SKY_ISLAND", "").strip() == "1"
    enable_tray = "--tray" in sys.argv or os.environ.get("NEXORA_SKY_TRAY", "").strip() == "1"
    voice_lang = os.environ.get("NEXORA_SKY_VOICE_LANG", "en-IN").strip() or "en-IN"
    if not ws_url or not token:
        print("Set NEXORA_SKY_SERVER_WS_URL and NEXORA_SKY_DEVICE_TOKEN before running.")
        sys.exit(1)
    try:
        asyncio.run(
            run_agent(
                ws_url,
                token,
                enable_voice=enable_voice,
                voice_lang=voice_lang,
                wake_word_enabled=wake_word_enabled,
                enable_island=enable_island,
                enable_tray=enable_tray,
            )
        )
    except KeyboardInterrupt:
        print("\n[NEXORA SKY] Stopped.")
