"""Minimal RFC 6455 WebSocket client on the Python standard library (no third-party packages, so it
runs inside Blender and Unreal's embedded Python). Text and binary frames, fragmentation, ping/pong,
close handshake and non-blocking polling."""
from __future__ import annotations

import base64
import hashlib
import os
import select
import socket
import struct
from typing import List, Optional, Tuple
from urllib.parse import urlparse

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
OP_CONT, OP_TEXT, OP_BINARY, OP_CLOSE, OP_PING, OP_PONG = 0x0, 0x1, 0x2, 0x8, 0x9, 0xA


class WebSocketError(ConnectionError):
    pass


class WebSocketClosed(WebSocketError):
    def __init__(self, code: int = 1000, reason: str = ""):
        super().__init__(f"websocket closed ({code}) {reason}".strip())
        self.code = code
        self.reason = reason


def accept_key(key: str) -> str:
    return base64.b64encode(hashlib.sha1((key + GUID).encode("ascii")).digest()).decode("ascii")


def encode_frame(opcode: int, payload: bytes, mask: bool = True, fin: bool = True) -> bytes:
    header = bytearray([(0x80 if fin else 0) | opcode])
    n = len(payload)
    mbit = 0x80 if mask else 0
    if n < 126:
        header.append(mbit | n)
    elif n < 65536:
        header.append(mbit | 126)
        header += struct.pack(">H", n)
    else:
        header.append(mbit | 127)
        header += struct.pack(">Q", n)
    if not mask:
        return bytes(header) + payload
    key = os.urandom(4)
    masked = bytes(b ^ key[i & 3] for i, b in enumerate(payload)) if n < 4096 else _mask_fast(payload, key)
    return bytes(header) + key + masked


def _mask_fast(payload: bytes, key: bytes) -> bytes:
    n = len(payload)
    k = int.from_bytes((key * (n // 4 + 1))[:n], "little")
    return (int.from_bytes(payload, "little") ^ k).to_bytes(n, "little")


class WebSocketClient:
    def __init__(self, url: str, timeout: float = 5.0, max_message: int = 256 * 1024 * 1024):
        parsed = urlparse(url)
        if parsed.scheme not in ("ws",):
            raise WebSocketError(f"unsupported scheme {parsed.scheme!r} (the HyperStage bridge serves plain ws:// on localhost)")
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or 80
        self.path = (parsed.path or "/") + (f"?{parsed.query}" if parsed.query else "")
        self.timeout = timeout
        self.max_message = max_message
        self.sock: Optional[socket.socket] = None
        self._buf = bytearray()
        self._fragments: List[bytes] = []
        self._frag_op = 0
        self.closed = False

    # ----------------------------------------------------------------------------------- connection
    def connect(self) -> "WebSocketClient":
        sock = socket.create_connection((self.host, self.port), timeout=self.timeout)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        request = (
            f"GET {self.path} HTTP/1.1\r\nHost: {self.host}:{self.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: hyperstage-py/3.3.0\r\n\r\n"
        )
        sock.sendall(request.encode("ascii"))
        response = bytearray()
        while b"\r\n\r\n" not in response:
            chunk = sock.recv(4096)
            if not chunk:
                raise WebSocketError("connection closed during handshake")
            response += chunk
            if len(response) > 65536:
                raise WebSocketError("handshake response too large")
        head, _, rest = bytes(response).partition(b"\r\n\r\n")
        lines = head.decode("latin-1").split("\r\n")
        if not lines[0].startswith("HTTP/1.1 101"):
            raise WebSocketError(f"handshake rejected: {lines[0]}")
        headers = {}
        for line in lines[1:]:
            name, _, value = line.partition(":")
            headers[name.strip().lower()] = value.strip()
        if headers.get("sec-websocket-accept") != accept_key(key):
            raise WebSocketError("handshake failed: bad Sec-WebSocket-Accept")
        self._buf += rest
        sock.setblocking(True)
        self.sock = sock
        return self

    def close(self, code: int = 1000, reason: str = "") -> None:
        if self.sock is None:
            return
        try:
            if not self.closed:
                self.sock.sendall(encode_frame(OP_CLOSE, struct.pack(">H", code) + reason.encode("utf-8")))
        except OSError:
            pass
        finally:
            self.closed = True
            try:
                self.sock.close()
            finally:
                self.sock = None

    # -------------------------------------------------------------------------------------- sending
    def send_text(self, text: str) -> None:
        self._send(OP_TEXT, text.encode("utf-8"))

    def send_binary(self, data: bytes) -> None:
        self._send(OP_BINARY, data)

    def _send(self, opcode: int, payload: bytes) -> None:
        if self.sock is None or self.closed:
            raise WebSocketClosed(1006, "not connected")
        self.sock.sendall(encode_frame(opcode, payload))

    # ------------------------------------------------------------------------------------ receiving
    def _fill(self, timeout: Optional[float]) -> bool:
        if self.sock is None:
            raise WebSocketClosed(1006, "not connected")
        ready, _, _ = select.select([self.sock], [], [], timeout)
        if not ready:
            return False
        chunk = self.sock.recv(65536)
        if not chunk:
            self.closed = True
            raise WebSocketClosed(1006, "connection lost")
        self._buf += chunk
        return True

    def _parse_frame(self) -> Optional[Tuple[bool, int, bytes]]:
        b = self._buf
        if len(b) < 2:
            return None
        fin = bool(b[0] & 0x80)
        if b[0] & 0x70:
            raise WebSocketError("reserved bits set (no extensions negotiated)")
        opcode = b[0] & 0x0F
        masked = bool(b[1] & 0x80)
        n = b[1] & 0x7F
        pos = 2
        if n == 126:
            if len(b) < 4:
                return None
            n = struct.unpack_from(">H", b, 2)[0]
            pos = 4
        elif n == 127:
            if len(b) < 10:
                return None
            n = struct.unpack_from(">Q", b, 2)[0]
            pos = 10
        if n > self.max_message:
            raise WebSocketError(f"frame of {n} bytes exceeds limit")
        key = b""
        if masked:
            if len(b) < pos + 4:
                return None
            key = bytes(b[pos : pos + 4])
            pos += 4
        if len(b) < pos + n:
            return None
        payload = bytes(b[pos : pos + n])
        del b[: pos + n]
        if masked:
            payload = _mask_fast(payload, key)
        return fin, opcode, payload

    def recv(self, timeout: Optional[float] = None) -> Optional[str]:
        """Next complete text message, or None when nothing arrived within `timeout` seconds.
        The bridge protocol is JSON text only, so a binary message raises WebSocketError."""
        while True:
            frame = self._parse_frame()
            if frame is None:
                if not self._fill(timeout):
                    return None
                continue
            fin, opcode, payload = frame
            if opcode == OP_PING:
                self._send(OP_PONG, payload)
                continue
            if opcode == OP_PONG:
                continue
            if opcode == OP_CLOSE:
                code = struct.unpack_from(">H", payload, 0)[0] if len(payload) >= 2 else 1005
                reason = payload[2:].decode("utf-8", "replace")
                try:
                    if self.sock is not None and not self.closed:
                        self.sock.sendall(encode_frame(OP_CLOSE, payload[:2]))
                except OSError:
                    pass
                self.closed = True
                raise WebSocketClosed(code, reason)
            if opcode in (OP_TEXT, OP_BINARY):
                self._frag_op = opcode
                self._fragments = [payload]
            elif opcode == OP_CONT:
                self._fragments.append(payload)
            else:
                raise WebSocketError(f"unknown opcode {opcode}")
            if fin:
                data = b"".join(self._fragments)
                self._fragments = []
                if self._frag_op == OP_BINARY:
                    raise WebSocketError("unexpected binary message on a JSON text protocol")
                return data.decode("utf-8")

    def recv_all(self, timeout: float = 0.0) -> List[str]:
        """Every message available now (waits up to `timeout` for the first one)."""
        out: List[str] = []
        first = self.recv(timeout)
        while first is not None:
            out.append(first)
            first = self.recv(0.0)
        return out
