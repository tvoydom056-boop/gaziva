"""Pure-stdlib HTTP + RFC 6455 WebSocket E2E test server for Gaziva Telemost.

Imports `infra/whisper/meet.py` directly so Playwright E2E tests exercise the
real SQLite room helpers and `meet.meet_hub` signaling hub without requiring
fastapi, uvicorn, websockets, or httpx.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import os
from pathlib import Path
import secrets
import signal
import struct
import sys
import tempfile
import time
from typing import Any, Optional
from urllib.parse import parse_qs, unquote, urlsplit

REPO_ROOT = Path(__file__).resolve().parents[3]
WHISPER_DIR = REPO_ROOT / "infra" / "whisper"
if str(WHISPER_DIR) not in sys.path:
    sys.path.insert(0, str(WHISPER_DIR))

import meet  # noqa: E402

HOST_TEST_TOKEN = "test-host-token"
HOST_USER_ID = "@ilya:localhost"
HOST_DISPLAY_NAME = "Илья"
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_HTTP_BODY_BYTES = 1024 * 1024
MAX_HTTP_HEADER_BYTES = 64 * 1024

HTTP_REASONS = {
    200: "OK",
    204: "No Content",
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    409: "Conflict",
    410: "Gone",
    413: "Payload Too Large",
    426: "Upgrade Required",
    500: "Internal Server Error",
}


class HttpError(Exception):
    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


def _extract_bearer(headers: dict[str, str]) -> Optional[str]:
    auth = headers.get("authorization", "").strip()
    if not auth:
        return None
    parts = auth.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


def _authenticate_host(headers: dict[str, str]) -> tuple[str, str]:
    token = _extract_bearer(headers)
    if token != HOST_TEST_TOKEN:
        raise HttpError(401, "Unauthorized")
    return HOST_USER_ID, HOST_DISPLAY_NAME


def _encode_ws_frame(opcode: int, payload: bytes) -> bytes:
    header = bytearray([0x80 | (opcode & 0x0F)])
    length = len(payload)
    if length < 126:
        header.append(length)
    elif length <= 0xFFFF:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    return bytes(header) + payload


class StdlibMeetSocket:
    """RFC 6455 server-side WebSocket adapter implementing `meet.MeetSocket`."""

    def __init__(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        ws_key: str,
    ) -> None:
        self._reader = reader
        self._writer = writer
        self._ws_key = ws_key
        self._write_lock = asyncio.Lock()
        self._accepted = False
        self._closed = False
        self._close_sent = False

    async def accept(self) -> None:
        if self._accepted or self._closed:
            return
        digest = hashlib.sha1((self._ws_key + WS_GUID).encode("ascii")).digest()
        accept_value = base64.b64encode(digest).decode("ascii")
        response = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept_value}\r\n"
            "\r\n"
        ).encode("ascii")
        async with self._write_lock:
            self._writer.write(response)
            await self._writer.drain()
        self._accepted = True

    async def _send_raw_frame(self, opcode: int, payload: bytes = b"") -> None:
        if self._closed:
            return
        frame = _encode_ws_frame(opcode, payload)
        async with self._write_lock:
            if self._closed:
                return
            self._writer.write(frame)
            await self._writer.drain()

    async def _read_frame(self) -> tuple[bool, int, bytes]:
        hdr = await self._reader.readexactly(2)
        first, second = hdr[0], hdr[1]
        fin = bool(first & 0x80)
        opcode = first & 0x0F
        masked = bool(second & 0x80)
        length = second & 0x7F

        if length == 126:
            length = struct.unpack("!H", await self._reader.readexactly(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", await self._reader.readexactly(8))[0]

        if length > meet.MAX_MEET_FRAME_BYTES:
            await self.close(code=1009, reason="Frame too large")
            raise EOFError("WebSocket frame too large")

        mask_key = await self._reader.readexactly(4) if masked else b""
        payload = await self._reader.readexactly(length) if length > 0 else b""
        if masked and payload:
            payload = bytes(b ^ mask_key[i & 3] for i, b in enumerate(payload))

        return fin, opcode, payload

    async def receive_text(self) -> str:
        if self._closed:
            raise EOFError("WebSocket closed")

        frag_chunks: list[bytes] = []
        frag_size = 0
        collecting_text = False

        try:
            while True:
                fin, opcode, payload = await self._read_frame()

                if opcode == 0x8:  # Close
                    close_code = 1000
                    if len(payload) >= 2:
                        close_code = struct.unpack("!H", payload[:2])[0]
                    await self.close(code=close_code)
                    raise EOFError("WebSocket client closed")

                if opcode == 0x9:  # Ping -> Pong
                    await self._send_raw_frame(0xA, payload[:125])
                    continue

                if opcode == 0xA:  # Pong
                    continue

                if opcode == 0x1:  # Text
                    if fin:
                        return payload.decode("utf-8", errors="replace")
                    collecting_text = True
                    frag_chunks = [payload]
                    frag_size = len(payload)
                    continue

                if opcode == 0x0 and collecting_text:  # Continuation
                    frag_size += len(payload)
                    if frag_size > meet.MAX_MEET_FRAME_BYTES:
                        await self.close(code=1009, reason="Message too large")
                        raise EOFError("WebSocket fragmented message too large")
                    frag_chunks.append(payload)
                    if fin:
                        data = b"".join(frag_chunks)
                        return data.decode("utf-8", errors="replace")
                    continue

                if opcode == 0x2:  # Ignore binary frames safely
                    continue
        except (asyncio.IncompleteReadError, ConnectionResetError, BrokenPipeError, OSError):
            self._closed = True
            raise EOFError("WebSocket disconnected") from None

    async def send_json(self, payload: dict[str, Any]) -> None:
        if self._closed:
            raise ConnectionResetError("WebSocket closed")
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            await self._send_raw_frame(0x1, encoded)
        except (ConnectionResetError, BrokenPipeError, OSError):
            self._closed = True
            raise

    async def close(self, code: int = 1000, reason: str = "") -> None:
        if self._closed:
            return
        try:
            if self._accepted and not self._close_sent:
                self._close_sent = True
                reason_bytes = reason.encode("utf-8")[:123]
                payload = struct.pack("!H", int(code)) + reason_bytes
                await self._send_raw_frame(0x8, payload)
        except Exception:
            pass
        finally:
            self._closed = True
            try:
                self._writer.close()
                await self._writer.wait_closed()
            except Exception:
                pass


async def _send_json_response(
    writer: asyncio.StreamWriter,
    status: int,
    payload: Any,
) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    reason = HTTP_REASONS.get(status, "OK")
    head = (
        f"HTTP/1.1 {status} {reason}\r\n"
        "Content-Type: application/json; charset=utf-8\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Cache-Control: no-store\r\n"
        "Connection: close\r\n"
        "\r\n"
    ).encode("ascii")
    try:
        writer.write(head + body)
        await writer.drain()
    except (ConnectionResetError, BrokenPipeError, OSError):
        pass


async def _read_chunked_body(reader: asyncio.StreamReader) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        size_line = await reader.readline()
        if not size_line:
            break
        size_token = size_line.split(b";", 1)[0].strip()
        try:
            chunk_len = int(size_token, 16)
        except ValueError:
            raise HttpError(400, "Invalid chunked encoding") from None
        if chunk_len == 0:
            # Consume trailing CRLF / trailer lines
            while True:
                trailer = await reader.readline()
                if not trailer or trailer in (b"\r\n", b"\n"):
                    break
            break
        total += chunk_len
        if total > MAX_HTTP_BODY_BYTES:
            raise HttpError(413, "Payload Too Large")
        chunks.append(await reader.readexactly(chunk_len))
        await reader.readexactly(2)
    return b"".join(chunks)


async def _read_http_body(reader: asyncio.StreamReader, headers: dict[str, str]) -> bytes:
    te = headers.get("transfer-encoding", "").lower()
    if "chunked" in te:
        return await _read_chunked_body(reader)
    cl_raw = headers.get("content-length")
    if not cl_raw:
        return b""
    try:
        content_length = int(cl_raw)
    except ValueError:
        raise HttpError(400, "Invalid Content-Length") from None
    if content_length < 0:
        raise HttpError(400, "Invalid Content-Length")
    if content_length > MAX_HTTP_BODY_BYTES:
        raise HttpError(413, "Payload Too Large")
    if content_length == 0:
        return b""
    return await reader.readexactly(content_length)


def _parse_json_object(body: bytes) -> dict[str, Any]:
    if not body or not body.strip():
        return {}
    try:
        parsed = json.loads(body.decode("utf-8"))
    except Exception:
        raise HttpError(400, "Invalid JSON body") from None
    if not isinstance(parsed, dict):
        raise HttpError(400, "JSON body must be an object")
    return parsed


def _parse_expires_at(raw_expires_days: Any, now: int) -> int:
    if raw_expires_days is None or raw_expires_days == 0:
        return 0
    if isinstance(raw_expires_days, bool) or not isinstance(raw_expires_days, int):
        raise HttpError(400, "Invalid expires_days")
    if raw_expires_days < 0 or raw_expires_days > meet.MAX_MEET_EXPIRES_DAYS:
        raise HttpError(400, "Invalid expires_days")
    return 0 if raw_expires_days == 0 else now + raw_expires_days * 86400


class MeetTestServer:
    def __init__(self, db_path: str, domain: str = "127.0.0.1") -> None:
        self.db_path = db_path
        self.domain = domain

    async def handle_client(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        is_websocket = False
        try:
            request_line = await asyncio.wait_for(reader.readline(), timeout=15.0)
            if not request_line:
                return
            parts = request_line.decode("latin-1").strip().split(" ")
            if len(parts) < 2:
                await _send_json_response(writer, 400, {"detail": "Bad request line"})
                return
            method, target = parts[0].upper(), parts[1]

            headers: dict[str, str] = {}
            header_bytes = len(request_line)
            while True:
                line = await asyncio.wait_for(reader.readline(), timeout=15.0)
                if not line or line in (b"\r\n", b"\n"):
                    break
                header_bytes += len(line)
                if header_bytes > MAX_HTTP_HEADER_BYTES:
                    await _send_json_response(writer, 400, {"detail": "Headers too large"})
                    return
                decoded = line.decode("latin-1")
                if ":" in decoded:
                    key, val = decoded.split(":", 1)
                    headers[key.strip().lower()] = val.strip()

            parsed = urlsplit(target)
            path = unquote(parsed.path)
            query = parse_qs(parsed.query)

            # WebSocket upgrade: GET /api/meet/{code}/ws?token=...
            if path.startswith("/api/meet/") and path.endswith("/ws"):
                segments = path.split("/")
                if len(segments) == 5 and segments[1] == "api" and segments[2] == "meet" and segments[4] == "ws":
                    code = segments[3]
                    if method != "GET":
                        await _send_json_response(writer, 405, {"detail": "Method Not Allowed"})
                        return
                    upgrade_hdr = headers.get("upgrade", "").lower()
                    ws_key = headers.get("sec-websocket-key", "").strip()
                    if upgrade_hdr != "websocket" or not ws_key:
                        await _send_json_response(writer, 426, {"detail": "Upgrade Required"})
                        return
                    is_websocket = True
                    token_list = query.get("token")
                    token = token_list[0] if token_list else None
                    sock = StdlibMeetSocket(reader, writer, ws_key)
                    await meet.meet_hub.serve_socket(code, token, sock, self.db_path)
                    return

            body = await _read_http_body(reader, headers)
            status, payload = await self._dispatch_http(method, path, headers, body)
            await _send_json_response(writer, status, payload)
        except HttpError as exc:
            await _send_json_response(writer, exc.status, {"detail": exc.detail})
        except (asyncio.TimeoutError, asyncio.IncompleteReadError, ConnectionResetError, BrokenPipeError, OSError):
            pass
        except Exception as exc:
            if not is_websocket:
                print(f"meet-test-server error: {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
                await _send_json_response(writer, 500, {"detail": "Internal Server Error"})
        finally:
            if not is_websocket:
                try:
                    writer.close()
                    await writer.wait_closed()
                except Exception:
                    pass

    async def _dispatch_http(
        self,
        method: str,
        path: str,
        headers: dict[str, str],
        body: bytes,
    ) -> tuple[int, dict[str, Any]]:
        if path == "/health":
            if method == "GET":
                return 200, {"status": "ok"}
            raise HttpError(405, "Method Not Allowed")

        if path == "/api/meet":
            if method == "POST":
                user_id, display_name = _authenticate_host(headers)
                payload = _parse_json_object(body)
                now = int(time.time())
                expires_at = _parse_expires_at(payload.get("expires_days"), now)
                title = meet.sanitize_meet_title(payload.get("title"), display_name)
                code = meet.generate_meet_code()
                row = await asyncio.to_thread(
                    meet.db_create_meet_room,
                    self.db_path,
                    code=code,
                    title=title,
                    created_by=user_id,
                    created_by_name=display_name,
                    created_at=now,
                    expires_at=expires_at,
                )
                return 200, meet.format_meet_room_row(
                    row,
                    self.domain,
                    active_count=0,
                    participant_names=[],
                    include_creator_id=True,
                )

            if method == "GET":
                user_id, _ = _authenticate_host(headers)
                rows = await asyncio.to_thread(meet.db_list_meet_rooms, self.db_path, user_id)
                rooms: list[dict[str, Any]] = []
                for row in rows:
                    active_count, names = meet.meet_hub.get_room_stats(str(row["code"]))
                    rooms.append(
                        meet.format_meet_room_row(
                            row,
                            self.domain,
                            active_count=active_count,
                            participant_names=names,
                            include_creator_id=True,
                        )
                    )
                return 200, {"rooms": rooms}

            raise HttpError(405, "Method Not Allowed")

        if path.startswith("/api/meet/"):
            segments = path.split("/")
            if len(segments) == 4 and segments[1] == "api" and segments[2] == "meet":
                code = segments[3]
                if method == "DELETE":
                    user_id, _ = _authenticate_host(headers)
                    if not meet.MEET_CODE_RE.fullmatch(code):
                        raise HttpError(404, "Meet room not found")
                    result = await asyncio.to_thread(
                        meet.db_revoke_meet_room,
                        self.db_path,
                        code,
                        user_id,
                    )
                    if result == "not_found":
                        raise HttpError(404, "Meet room not found")
                    if result == "forbidden":
                        raise HttpError(403, "Forbidden")
                    await meet.meet_hub.close_room(code, reason="Встреча завершена организатором")
                    return 200, {"ok": True, "code": code}

                if method == "GET":
                    if not meet.MEET_CODE_RE.fullmatch(code):
                        raise HttpError(404, "Meet room not found")
                    row = await asyncio.to_thread(meet.db_get_meet_room, self.db_path, code)
                    if row is None:
                        raise HttpError(404, "Meet room not found")
                    if not meet.is_meet_room_active(row):
                        raise HttpError(410, "Meet room is expired or closed")
                    active_count, _ = meet.meet_hub.get_room_stats(code)
                    return 200, {
                        "valid": True,
                        "code": str(row["code"]),
                        "title": str(row["title"]),
                        "host_name": str(row["created_by_name"]),
                        "created_at": int(row["created_at"]),
                        "expires_at": int(row["expires_at"]),
                        "active_count": active_count,
                        "max_participants": meet.MAX_MEET_PARTICIPANTS,
                        "participants": meet.meet_hub.list_public_participants(code),
                    }

                raise HttpError(405, "Method Not Allowed")

            if len(segments) == 5 and segments[1] == "api" and segments[2] == "meet":
                code = segments[3]
                action = segments[4]

                if action == "join":
                    if method != "POST":
                        raise HttpError(405, "Method Not Allowed")
                    if not meet.MEET_CODE_RE.fullmatch(code):
                        raise HttpError(404, "Meet room not found")
                    row = await asyncio.to_thread(meet.db_get_meet_room, self.db_path, code)
                    if row is None:
                        raise HttpError(404, "Meet room not found")
                    if not meet.is_meet_room_active(row):
                        raise HttpError(410, "Meet room is expired or closed")

                    payload = _parse_json_object(body)
                    raw_display_name = payload.get("display_name")
                    if raw_display_name is not None and not isinstance(raw_display_name, str):
                        raise HttpError(400, "Invalid display_name")
                    raw_reconnect = payload.get("reconnect_token")
                    if raw_reconnect is not None and not isinstance(raw_reconnect, str):
                        raise HttpError(400, "Invalid reconnect_token")
                    reconnect_token = (
                        raw_reconnect.strip()
                        if isinstance(raw_reconnect, str) and raw_reconnect.strip()
                        else None
                    )

                    is_host = False
                    fallback_name = "Гость"
                    bearer = _extract_bearer(headers)
                    if bearer == HOST_TEST_TOKEN:
                        is_host = HOST_USER_ID == str(row["created_by"])
                        fallback_name = HOST_DISPLAY_NAME

                    clean_name = meet.sanitize_meet_name(raw_display_name, fallback=fallback_name)
                    try:
                        session = meet.meet_hub.register_session(
                            code,
                            display_name=clean_name,
                            is_host=is_host,
                            reconnect_token=reconnect_token,
                            room_title=str(row["title"]),
                            host_name=str(row["created_by_name"]),
                        )
                    except meet.MeetRoomFullError:
                        raise HttpError(409, "Комната заполнена") from None

                    return 200, {
                        "code": str(row["code"]),
                        "title": str(row["title"]),
                        "host_name": str(row["created_by_name"]),
                        "participant_id": session.participant_id,
                        "display_name": session.name,
                        "is_host": session.is_host,
                        "session_token": session.session_token,
                        "ice_servers": [],
                        "ice_ttl": meet.MEET_TURN_TTL_SEC,
                    }

                if action == "ice":
                    if method != "POST":
                        raise HttpError(405, "Method Not Allowed")
                    session_token = _extract_bearer(headers)
                    if not session_token:
                        raise HttpError(401, "Unauthorized")
                    if not meet.MEET_CODE_RE.fullmatch(code):
                        raise HttpError(404, "Meet room not found")
                    row = await asyncio.to_thread(meet.db_get_meet_room, self.db_path, code)
                    if row is None:
                        raise HttpError(404, "Meet room not found")
                    if not meet.is_meet_room_active(row):
                        raise HttpError(410, "Meet room is expired or closed")
                    session = meet.meet_hub.validate_session(code, session_token)
                    if session is None:
                        raise HttpError(401, "Unauthorized")
                    return 200, {
                        "ice_servers": [],
                        "ice_ttl": meet.MEET_TURN_TTL_SEC,
                    }

        raise HttpError(404, "Not Found")


async def _run_server(host: str, port: int) -> None:
    tmp_dir = tempfile.mkdtemp(prefix="gaziva_meet_e2e_")
    db_path = os.path.join(tmp_dir, f"meet_{secrets.token_hex(4)}.db")
    meet.meet_hub.reset()
    # Initialize schema eagerly so concurrent first requests never race DDL
    conn = meet.open_meet_db(db_path)
    conn.close()

    app = MeetTestServer(db_path=db_path, domain=f"{host}")
    server = await asyncio.start_server(app.handle_client, host=host, port=port)
    bound_port = server.sockets[0].getsockname()[1]

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except NotImplementedError:
                pass

    print(f"READY {bound_port}", flush=True)

    try:
        async with server:
            await stop_event.wait()
    finally:
        meet.meet_hub.reset()
        for suffix in ("", "-wal", "-shm"):
            try:
                os.remove(db_path + suffix)
            except OSError:
                pass
        try:
            os.rmdir(tmp_dir)
        except OSError:
            pass


def main() -> None:
    parser = argparse.ArgumentParser(description="Gaziva Telemost E2E signaling server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    try:
        asyncio.run(_run_server(args.host, args.port))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
