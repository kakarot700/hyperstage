"""HyperStage live-link bridge client, protocol `hyperstage-bridge` v1 (docs/bridge-protocol.md).

Host-agnostic: hosts call `poll()` from their UI timer and handle the returned server messages
(`scene`, `patched`, `scene_replaced`, `lint`, `play_state`, `frame`, `pong`, `error`)."""
from __future__ import annotations

import itertools
import json
import time
from typing import Any, Callable, Dict, List, Optional, Sequence

from .patch import PatchOp, validate_op
from .wsclient import WebSocketClient, WebSocketError

PROTOCOL = "hyperstage-bridge"
VERSION = 1
DEFAULT_URL = "ws://127.0.0.1:7781"
SERVER_TYPES = ("welcome", "scene", "patched", "scene_replaced", "lint", "play_state", "frame", "pong", "error")


class BridgeError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(f"{code}: {message}")
        self.code = code


def parse_server_message(text: str) -> Dict[str, Any]:
    try:
        msg = json.loads(text)
    except json.JSONDecodeError as exc:
        raise BridgeError("bad_json", f"server sent invalid JSON ({exc})") from exc
    if not isinstance(msg, dict) or msg.get("type") not in SERVER_TYPES:
        raise BridgeError("bad_message", f"unknown server message {str(msg)[:120]}")
    return msg


class BridgeClient:
    def __init__(self, url: str = DEFAULT_URL, client_name: str = "hyperstage-python", kind: str = "python", client_version: str = "3.3.0", timeout: float = 5.0):
        self.url = url
        self.client_name = client_name
        self.kind = kind
        self.client_version = client_version
        self.timeout = timeout
        self.ws: Optional[WebSocketClient] = None
        self.session_id: Optional[str] = None
        self.revision = 0
        self.capabilities: List[str] = []
        self.server_version = ""
        self._ids = itertools.count(1)
        self._pending: List[Dict[str, Any]] = []
        self.listeners: List[Callable[[Dict[str, Any]], None]] = []

    @property
    def connected(self) -> bool:
        return self.ws is not None and not self.ws.closed

    def connect(self, snapshot: str = "json") -> Dict[str, Any]:
        """Opens the socket, sends hello and returns the welcome message. With snapshot json|glb the
        server follows the welcome with a `scene` message, available from `wait_for("scene")`."""
        self.ws = WebSocketClient(self.url, timeout=self.timeout).connect()
        self._send({"type": "hello", "protocol": PROTOCOL, "version": VERSION, "client": {"name": self.client_name, "kind": self.kind, "version": self.client_version}, "snapshot": snapshot})
        welcome = self.wait_for("welcome")
        self.session_id = welcome.get("sessionId")
        self.revision = int(welcome.get("revision", 0))
        self.capabilities = list(welcome.get("capabilities") or [])
        self.server_version = str((welcome.get("server") or {}).get("version", ""))
        if welcome.get("version") != VERSION:
            raise BridgeError("version_mismatch", f"server speaks v{welcome.get('version')}, client v{VERSION}")
        return welcome

    def close(self) -> None:
        if self.ws is not None:
            self.ws.close()
        self.ws = None

    # ------------------------------------------------------------------------------------ requests
    def _next_id(self) -> str:
        return f"{self.kind}-{next(self._ids)}"

    def _send(self, msg: Dict[str, Any]) -> None:
        if self.ws is None:
            raise BridgeError("internal", "not connected")
        self.ws.send_text(json.dumps(msg, separators=(",", ":")))

    def get_scene(self, fmt: str = "json") -> str:
        rid = self._next_id()
        self._send({"type": "get_scene", "requestId": rid, "format": fmt})
        return rid

    def patch(self, ops: Sequence[PatchOp], base_revision: Optional[int] = None) -> str:
        if not ops:
            raise BridgeError("invalid_patch", "patch needs at least one op")
        for op in ops:
            validate_op(op)
        rid = self._next_id()
        msg: Dict[str, Any] = {"type": "patch", "requestId": rid, "ops": list(ops)}
        if base_revision is not None:
            msg["baseRevision"] = base_revision
        self._send(msg)
        return rid

    def set_scene(self, scene: Optional[Dict[str, Any]] = None, glb_base64: Optional[str] = None, base_revision: Optional[int] = None) -> str:
        rid = self._next_id()
        msg: Dict[str, Any] = {"type": "set_scene", "requestId": rid}
        if scene is not None:
            msg["scene"] = scene
        if glb_base64 is not None:
            msg["glbBase64"] = glb_base64
        if base_revision is not None:
            msg["baseRevision"] = base_revision
        self._send(msg)
        return rid

    def lint(self) -> str:
        rid = self._next_id()
        self._send({"type": "lint", "requestId": rid})
        return rid

    def play(self, fps: Optional[float] = None) -> str:
        rid = self._next_id()
        msg: Dict[str, Any] = {"type": "play", "requestId": rid}
        if fps is not None:
            msg["fps"] = fps
        self._send(msg)
        return rid

    def stop(self) -> str:
        rid = self._next_id()
        self._send({"type": "stop", "requestId": rid})
        return rid

    def ping(self) -> str:
        rid = self._next_id()
        self._send({"type": "ping", "requestId": rid, "t": time.time() * 1000})
        return rid

    # ------------------------------------------------------------------------------------ receiving
    def _track(self, msg: Dict[str, Any]) -> None:
        rev = msg.get("revision")
        if isinstance(rev, int) and rev > self.revision:
            self.revision = rev
        for listener in list(self.listeners):
            listener(msg)

    def poll(self, timeout: float = 0.0) -> List[Dict[str, Any]]:
        """Messages that arrived since the last call (plus any buffered by wait_for)."""
        out, self._pending = self._pending, []
        if self.ws is None:
            return out
        for text in self.ws.recv_all(timeout if not out else 0.0):
            msg = parse_server_message(text)
            self._track(msg)
            out.append(msg)
        return out

    def wait_for(self, msg_type: str, request_id: Optional[str] = None, timeout: Optional[float] = None) -> Dict[str, Any]:
        """Blocks until a message of `msg_type` (answering `request_id` when given) arrives. Other
        messages are kept for the next poll(). An `error` answering the request raises BridgeError."""
        deadline = time.monotonic() + (self.timeout if timeout is None else timeout)
        for i, msg in enumerate(self._pending):
            if self._matches(msg, msg_type, request_id):
                return self._pending.pop(i)
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise BridgeError("timeout", f"no {msg_type} message within the timeout")
            if self.ws is None:
                raise BridgeError("internal", "not connected")
            try:
                text = self.ws.recv(remaining)
            except WebSocketError as exc:
                raise BridgeError("internal", str(exc)) from exc
            if text is None:
                continue
            msg = parse_server_message(text)
            self._track(msg)
            if msg["type"] == "error" and (request_id is None or msg.get("requestId") == request_id):
                raise BridgeError(str(msg.get("code")), str(msg.get("message")))
            if self._matches(msg, msg_type, request_id):
                return msg
            self._pending.append(msg)

    @staticmethod
    def _matches(msg: Dict[str, Any], msg_type: str, request_id: Optional[str]) -> bool:
        return msg.get("type") == msg_type and (request_id is None or msg.get("requestId") == request_id)

    def request_lint(self, scene: Optional[Dict[str, Any]] = None, timeout: float = 60.0) -> Dict[str, Any]:
        """Optionally replaces the bridge scene, then lints it and returns the `lint` message."""
        if scene is not None:
            rid = self.set_scene(scene)
            self.wait_for("scene_replaced", rid, timeout)
        rid = self.lint()
        return self.wait_for("lint", rid, timeout)
