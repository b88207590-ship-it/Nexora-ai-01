#!/usr/bin/env python3
"""
Chrome Native Messaging Host for NEXORA SKY (com.nexora.sky).
Bridges the Chrome Manifest V3 extension directly to nexora_sky_agent.execute_step_sync.
"""

import json
import struct
import sys

from nexora_sky_agent import execute_step_sync


def read_message():
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("@I", raw_len)[0]
    raw_msg = sys.stdin.buffer.read(msg_len)
    if not raw_msg:
        return None
    return json.loads(raw_msg.decode("utf-8"))


def send_message(payload):
    encoded = json.dumps(payload).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("@I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def main():
    while True:
        msg = read_message()
        if msg is None:
            break
        if msg.get("type") == "execute_action":
            step = msg.get("step", {})
            cursor_events = []
            try:
                result = execute_step_sync(
                    step,
                    lambda x, y, ev, lbl, rect: cursor_events.append(
                        {"x": x, "y": y, "event": ev, "label": lbl, "targetRect": rect}
                    ),
                )
                send_message({"ok": True, "message": result, "cursorEvents": cursor_events})
            except Exception as exc:
                send_message({"ok": False, "message": str(exc)[:300]})
        elif msg.get("type") == "ping":
            send_message({"ok": True, "message": "pong"})


if __name__ == "__main__":
    main()
