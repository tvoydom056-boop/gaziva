from __future__ import annotations

import asyncio
import base64
from collections import deque
from dataclasses import dataclass, field
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
from typing import Any, Optional, Protocol

logger = logging.getLogger("gaziva.meet")

MEET_CODE_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")

MAX_MEET_PARTICIPANTS = 8
MAX_MEET_CHAT_HISTORY = 50
MAX_MEET_CHAT_LEN = 2000
MAX_MEET_TITLE_LEN = 80
MAX_MEET_NAME_LEN = 48
MAX_MEET_EXPIRES_DAYS = 365
MAX_MEET_STREAM_ID_LEN = 128
MAX_MEET_FRAME_BYTES = 65536
MAX_MEET_MSG_PER_SEC = 120
MEET_TURN_TTL_SEC = 86400
SESSION_RESERVATION_TTL_SEC = 60.0

WS_CLOSE_UNAUTHORIZED = 4401
WS_CLOSE_SUPERSEDED = 4409
WS_CLOSE_GONE = 4410


class MeetRoomFullError(Exception):
    """Raised when a meet room already holds MAX_MEET_PARTICIPANTS active participants."""


class MeetSocket(Protocol):
    async def accept(self) -> None: ...

    async def receive_text(self) -> str: ...

    async def send_json(self, payload: dict[str, Any]) -> None: ...

    async def close(self, code: int = 1000, reason: str = "") -> None: ...


def _strip_control_chars(raw: str, *, allow_newline: bool = False) -> str:
    if allow_newline:
        raw = raw.replace("\r\n", "\n").replace("\r", "\n")
        return "".join(
            ch
            for ch in raw
            if ch == "\n" or not unicodedata.category(ch).startswith("C")
        )
    return "".join(ch for ch in raw if not unicodedata.category(ch).startswith("C"))


def generate_meet_code() -> str:
    return secrets.token_urlsafe(12)


def sanitize_meet_name(raw_name: Optional[str], fallback: str = "Гость") -> str:
    if isinstance(raw_name, str):
        cleaned = _strip_control_chars(raw_name).strip()[:MAX_MEET_NAME_LEN].strip()
        if cleaned:
            return cleaned
    fb = _strip_control_chars(fallback).strip()[:MAX_MEET_NAME_LEN].strip()
    return fb or "Гость"


def sanitize_meet_title(raw_title: Optional[str], created_by_name: str) -> str:
    if isinstance(raw_title, str):
        cleaned = _strip_control_chars(raw_title).strip()[:MAX_MEET_TITLE_LEN].strip()
        if cleaned:
            return cleaned
    default_name = sanitize_meet_name(created_by_name, fallback="участником")
    return f"Звонок с {default_name}"[:MAX_MEET_TITLE_LEN]


def sanitize_chat_text(raw_text: Any) -> Optional[str]:
    if not isinstance(raw_text, str):
        return None
    cleaned = _strip_control_chars(raw_text, allow_newline=True).strip()
    if not cleaned or len(cleaned) > MAX_MEET_CHAT_LEN:
        return None
    return cleaned


def _sanitize_stream_id(raw_value: Any) -> Optional[str]:
    if not isinstance(raw_value, str):
        return None
    cleaned = _strip_control_chars(raw_value).strip()[:MAX_MEET_STREAM_ID_LEN]
    return cleaned or None


def sanitize_media_state(raw_media: Any) -> dict[str, Any]:
    data = raw_media if isinstance(raw_media, dict) else {}
    return {
        "recording": data.get("recording") is True,
        "micMuted": bool(data.get("micMuted", False)),
        "cameraOn": bool(data.get("cameraOn", False)),
        "screenOn": bool(data.get("screenOn", False)),
        "cameraStreamId": _sanitize_stream_id(data.get("cameraStreamId")),
        "screenStreamId": _sanitize_stream_id(data.get("screenStreamId")),
    }


def default_media_state() -> dict[str, Any]:
    return {
        "recording": False,
        "micMuted": False,
        "cameraOn": False,
        "screenOn": False,
        "cameraStreamId": None,
        "screenStreamId": None,
    }


def generate_meet_ice_servers(
    participant_id: str,
    *,
    domain: Optional[str] = None,
    secret: Optional[str] = None,
    ttl: int = MEET_TURN_TTL_SEC,
) -> tuple[list[dict[str, Any]], int]:
    effective_secret = (os.environ.get("TURN_SHARED_SECRET", "") if secret is None else secret).strip()
    effective_domain = (os.environ.get("DOMAIN", "localhost") if domain is None else domain).strip() or "localhost"
    if not effective_secret:
        return [], ttl

    expiry = int(time.time()) + int(ttl)
    username = f"{expiry}:meet_{participant_id}"
    digest = hmac.new(
        effective_secret.encode("utf-8"),
        username.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    credential = base64.b64encode(digest).decode("ascii")

    servers = [
        {
            "urls": [
                f"stun:{effective_domain}:3478",
                f"turn:{effective_domain}:3478?transport=udp",
                f"turn:{effective_domain}:3478?transport=tcp",
            ],
            "username": username,
            "credential": credential,
        }
    ]
    return servers, ttl


def open_meet_db(db_path: str) -> sqlite3.Connection:
    if db_path != ":memory:":
        parent = os.path.dirname(os.path.abspath(db_path))
        if parent:
            os.makedirs(parent, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=5.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS meet_rooms (
            code TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            created_by TEXT NOT NULL,
            created_by_name TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL DEFAULT 0,
            revoked INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    return conn


def is_meet_room_active(row: Optional[dict[str, Any]], now: Optional[int] = None) -> bool:
    if row is None:
        return False
    if int(row.get("revoked", 0)) != 0:
        return False
    expires_at = int(row.get("expires_at", 0))
    if expires_at == 0:
        return True
    current = int(time.time()) if now is None else now
    return expires_at > current


def format_meet_room_row(
    row: dict[str, Any],
    domain: str,
    *,
    active_count: int = 0,
    participant_names: Optional[list[str]] = None,
    include_creator_id: bool = True,
) -> dict[str, Any]:
    code = str(row["code"])
    result: dict[str, Any] = {
        "code": code,
        "title": str(row["title"]),
        "url": f"https://{domain}/?meet={code}",
        "created_by_name": str(row["created_by_name"]),
        "created_at": int(row["created_at"]),
        "expires_at": int(row["expires_at"]),
        "revoked": bool(row["revoked"]),
        "active_count": int(active_count),
        "participants": list(participant_names) if participant_names is not None else [],
    }
    if include_creator_id:
        result["created_by"] = str(row["created_by"])
    return result


def db_create_meet_room(
    db_path: str,
    *,
    code: str,
    title: str,
    created_by: str,
    created_by_name: str,
    created_at: int,
    expires_at: int = 0,
) -> dict[str, Any]:
    conn = open_meet_db(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            """
            INSERT INTO meet_rooms (
                code, title, created_by, created_by_name, created_at, expires_at, revoked
            ) VALUES (?, ?, ?, ?, ?, ?, 0)
            """,
            (code, title, created_by, created_by_name, created_at, expires_at),
        )
        conn.execute("COMMIT")
        return {
            "code": code,
            "title": title,
            "created_by": created_by,
            "created_by_name": created_by_name,
            "created_at": created_at,
            "expires_at": expires_at,
            "revoked": 0,
        }
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        conn.close()


def db_list_meet_rooms(db_path: str, created_by: str) -> list[dict[str, Any]]:
    conn = open_meet_db(db_path)
    try:
        rows = conn.execute(
            """
            SELECT code, title, created_by, created_by_name, created_at, expires_at, revoked
            FROM meet_rooms
            WHERE created_by = ?
            ORDER BY created_at DESC
            """,
            (created_by,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def db_get_meet_room(db_path: str, code: str) -> Optional[dict[str, Any]]:
    conn = open_meet_db(db_path)
    try:
        row = conn.execute(
            """
            SELECT code, title, created_by, created_by_name, created_at, expires_at, revoked
            FROM meet_rooms
            WHERE code = ?
            """,
            (code,),
        ).fetchone()
        return dict(row) if row is not None else None
    finally:
        conn.close()


def db_revoke_meet_room(db_path: str, code: str, user_id: str) -> str:
    conn = open_meet_db(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT created_by FROM meet_rooms WHERE code = ?",
            (code,),
        ).fetchone()
        if row is None:
            conn.execute("ROLLBACK")
            return "not_found"
        if str(row["created_by"]) != user_id:
            conn.execute("ROLLBACK")
            return "forbidden"
        conn.execute("UPDATE meet_rooms SET revoked = 1 WHERE code = ?", (code,))
        conn.execute("COMMIT")
        return "ok"
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        conn.close()


@dataclass
class MeetSession:
    participant_id: str
    session_token: str
    name: str
    is_host: bool
    joined_at: int
    last_seen: float
    media: dict[str, Any] = field(default_factory=default_media_state)

    def to_public_participant(self) -> dict[str, Any]:
        return {
            "id": self.participant_id,
            "name": self.name,
            "isHost": self.is_host,
            "joinedAt": self.joined_at,
            "media": dict(self.media),
        }

    def to_ws_self(self) -> dict[str, Any]:
        return {
            "id": self.participant_id,
            "name": self.name,
            "is_host": self.is_host,
            "media": dict(self.media),
        }

    def to_ws_peer(self) -> dict[str, Any]:
        return {
            "id": self.participant_id,
            "name": self.name,
            "is_host": self.is_host,
            "joined_at": self.joined_at,
            "media": dict(self.media),
        }


@dataclass
class _MeetRoomState:
    code: str
    title: str
    host_name: str
    started_at: int
    sessions: dict[str, MeetSession] = field(default_factory=dict)
    token_index: dict[str, str] = field(default_factory=dict)
    sockets: dict[str, MeetSocket] = field(default_factory=dict)
    chat_history: deque[dict[str, Any]] = field(
        default_factory=lambda: deque(maxlen=MAX_MEET_CHAT_HISTORY)
    )
    closed: bool = False


class MeetHub:
    """In-memory signaling and ephemeral chat hub for Gaziva Telemost rooms."""

    def __init__(self, *, reservation_ttl_sec: float = SESSION_RESERVATION_TTL_SEC) -> None:
        self._lock = threading.RLock()
        self._rooms: dict[str, _MeetRoomState] = {}
        self._reservation_ttl_sec = reservation_ttl_sec

    def reset(self) -> None:
        with self._lock:
            for room in self._rooms.values():
                room.closed = True
                room.chat_history.clear()
                room.sessions.clear()
                room.token_index.clear()
                room.sockets.clear()
            self._rooms.clear()

    def _prune_stale_sessions_locked(self, room: _MeetRoomState, now_mono: float) -> None:
        stale_ids = [
            pid
            for pid, sess in room.sessions.items()
            if pid not in room.sockets and (now_mono - sess.last_seen) > self._reservation_ttl_sec
        ]
        for pid in stale_ids:
            sess = room.sessions.pop(pid, None)
            if sess is not None and room.token_index.get(sess.session_token) == pid:
                room.token_index.pop(sess.session_token, None)

    def list_public_participants(self, code: str) -> list[dict[str, Any]]:
        with self._lock:
            room = self._rooms.get(code)
            if room is None:
                return []
            return [
                room.sessions[pid].to_public_participant()
                for pid in room.sockets
                if pid in room.sessions
            ]

    def get_room_stats(self, code: str) -> tuple[int, list[str]]:
        with self._lock:
            room = self._rooms.get(code)
            if room is None:
                return 0, []
            names = [room.sessions[pid].name for pid in room.sockets if pid in room.sessions]
            return len(names), names

    def register_session(
        self,
        code: str,
        *,
        display_name: str,
        is_host: bool,
        reconnect_token: Optional[str] = None,
        room_title: str = "",
        host_name: str = "",
    ) -> MeetSession:
        now_mono = time.monotonic()
        now_ms = int(time.time() * 1000)
        clean_name = sanitize_meet_name(display_name)

        with self._lock:
            room = self._rooms.get(code)
            if room is None:
                room = _MeetRoomState(
                    code=code,
                    title=room_title or f"Звонок с {host_name or clean_name}",
                    host_name=host_name,
                    started_at=now_ms,
                )
                self._rooms[code] = room
            else:
                if room_title:
                    room.title = room_title
                if host_name:
                    room.host_name = host_name

            self._prune_stale_sessions_locked(room, now_mono)

            if reconnect_token:
                matched_pid: Optional[str] = None
                for tok, pid in room.token_index.items():
                    if hmac.compare_digest(tok, reconnect_token):
                        matched_pid = pid
                        break
                if matched_pid is not None and matched_pid in room.sessions:
                    existing = room.sessions[matched_pid]
                    old_token = existing.session_token
                    new_token = secrets.token_urlsafe(32)
                    existing.name = clean_name
                    existing.is_host = bool(is_host)
                    existing.last_seen = now_mono
                    existing.session_token = new_token
                    if old_token in room.token_index:
                        room.token_index.pop(old_token, None)
                    room.token_index[new_token] = matched_pid
                    return existing

            if len(room.sessions) >= MAX_MEET_PARTICIPANTS:
                raise MeetRoomFullError("Комната заполнена")

            participant_id = f"p_{secrets.token_hex(8)}"
            session_token = secrets.token_urlsafe(32)
            session = MeetSession(
                participant_id=participant_id,
                session_token=session_token,
                name=clean_name,
                is_host=bool(is_host),
                joined_at=now_ms,
                last_seen=now_mono,
            )
            room.sessions[participant_id] = session
            room.token_index[session_token] = participant_id
            return session

    def validate_session(self, code: str, session_token: Optional[str]) -> Optional[MeetSession]:
        if not session_token or not isinstance(session_token, str):
            return None
        with self._lock:
            room = self._rooms.get(code)
            if room is None or room.closed:
                return None
            matched_pid: Optional[str] = None
            for tok, pid in room.token_index.items():
                if hmac.compare_digest(tok, session_token):
                    matched_pid = pid
                    break
            if matched_pid is None:
                return None
            return room.sessions.get(matched_pid)

    @staticmethod
    async def _safe_send(sock: MeetSocket, payload: dict[str, Any]) -> bool:
        try:
            await sock.send_json(payload)
            return True
        except Exception:
            return False

    @staticmethod
    async def _safe_close(sock: MeetSocket, code: int, reason: str = "") -> None:
        try:
            await sock.close(code=code, reason=reason)
        except Exception:
            pass

    async def close_room(
        self,
        code: str,
        reason: str = "Встреча завершена организатором",
    ) -> None:
        with self._lock:
            room = self._rooms.pop(code, None)
            if room is None:
                return
            room.closed = True
            room.chat_history.clear()
            targets = list(room.sockets.values())
            room.sockets.clear()
            room.sessions.clear()
            room.token_index.clear()

        if not targets:
            return

        payload = {"type": "room-closed", "reason": reason}
        for sock in targets:
            await self._safe_send(sock, payload)
            await self._safe_close(sock, WS_CLOSE_GONE, reason)

    async def _broadcast(
        self,
        room: _MeetRoomState,
        payload: dict[str, Any],
        *,
        exclude_pid: Optional[str] = None,
    ) -> None:
        with self._lock:
            if room.closed:
                return
            targets = [
                sock
                for pid, sock in room.sockets.items()
                if exclude_pid is None or pid != exclude_pid
            ]
        for sock in targets:
            await self._safe_send(sock, payload)

    async def serve_socket(
        self,
        code: str,
        session_token: Optional[str],
        sock: MeetSocket,
        db_path: Optional[str] = None,
    ) -> None:
        if not MEET_CODE_RE.fullmatch(code):
            await sock.accept()
            await self._safe_close(sock, WS_CLOSE_GONE, "Комната не найдена")
            return

        db_row: Optional[dict[str, Any]] = None
        if db_path is not None:
            try:
                db_row = await asyncio.to_thread(db_get_meet_room, db_path, code)
            except Exception as exc:
                logger.warning("Meet room DB lookup failed: %s", type(exc).__name__)
                await sock.accept()
                await self._safe_close(sock, WS_CLOSE_GONE, "Комната недоступна")
                return
            if not is_meet_room_active(db_row):
                await sock.accept()
                await self._safe_close(sock, WS_CLOSE_GONE, "Комната не найдена или завершена")
                return

        session = self.validate_session(code, session_token)
        if session is None:
            await sock.accept()
            await self._safe_close(sock, WS_CLOSE_UNAUTHORIZED, "Unauthorized")
            return

        await sock.accept()

        old_sock: Optional[MeetSocket] = None
        room: Optional[_MeetRoomState] = None
        superseded = False
        welcome_payload: dict[str, Any] = {}
        peer_payload: dict[str, Any] = {}

        with self._lock:
            room = self._rooms.get(code)
            if room is None or room.closed:
                room = None
            else:
                if db_row is not None:
                    room.title = str(db_row["title"])
                    room.host_name = str(db_row["created_by_name"])
                # Re-check session under lock in case room/session changed during accept()
                if room.sessions.get(session.participant_id) is not session:
                    room = None
                else:
                    old_sock = room.sockets.get(session.participant_id)
                    superseded = old_sock is not None and old_sock is not sock
                    room.sockets[session.participant_id] = sock
                    session.last_seen = time.monotonic()

                    peers = [
                        room.sessions[pid].to_ws_peer()
                        for pid in room.sockets
                        if pid != session.participant_id and pid in room.sessions
                    ]
                    welcome_payload = {
                        "type": "welcome",
                        "self": session.to_ws_self(),
                        "room": {
                            "code": room.code,
                            "title": room.title,
                            "host_name": room.host_name,
                            "started_at": room.started_at,
                        },
                        "peers": peers,
                        "chat_history": [dict(m) for m in room.chat_history],
                    }
                    peer_payload = session.to_ws_peer()

        if room is None:
            await self._safe_close(sock, WS_CLOSE_UNAUTHORIZED, "Unauthorized")
            return

        if old_sock is not None and old_sock is not sock:
            await self._safe_close(old_sock, WS_CLOSE_SUPERSEDED, "superseded")

        explicit_leave = False
        msg_times: deque[float] = deque()

        try:
            await sock.send_json(welcome_payload)

            if superseded:
                await self._broadcast(
                    room,
                    {"type": "peer-updated", "peer": peer_payload},
                    exclude_pid=session.participant_id,
                )
            else:
                await self._broadcast(
                    room,
                    {"type": "peer-joined", "peer": peer_payload},
                    exclude_pid=session.participant_id,
                )

            while True:
                raw_text = await sock.receive_text()
                if not isinstance(raw_text, str):
                    continue
                if len(raw_text) > MAX_MEET_FRAME_BYTES:
                    await self._safe_send(sock, {"type": "error", "detail": "Frame too large"})
                    continue

                now_mono = time.monotonic()
                cutoff = now_mono - 1.0
                while msg_times and msg_times[0] <= cutoff:
                    msg_times.popleft()
                if len(msg_times) >= MAX_MEET_MSG_PER_SEC:
                    continue
                msg_times.append(now_mono)

                try:
                    frame = json.loads(raw_text)
                except Exception:
                    continue
                if not isinstance(frame, dict):
                    continue

                msg_type = frame.get("type")
                if not isinstance(msg_type, str):
                    continue

                if msg_type == "ping":
                    with self._lock:
                        session.last_seen = now_mono
                    await self._safe_send(
                        sock,
                        {"type": "pong", "ts": int(time.time() * 1000)},
                    )
                elif msg_type == "signal":
                    target_id = frame.get("to")
                    if not isinstance(target_id, str) or not target_id or target_id == session.participant_id:
                        continue
                    relay: dict[str, Any] = {
                        "type": "signal",
                        "from": session.participant_id,
                    }
                    has_payload = False
                    if "description" in frame and isinstance(frame["description"], dict):
                        relay["description"] = frame["description"]
                        has_payload = True
                    if "candidate" in frame and (
                        frame["candidate"] is None or isinstance(frame["candidate"], dict)
                    ):
                        relay["candidate"] = frame["candidate"]
                        has_payload = True
                    if not has_payload:
                        continue
                    with self._lock:
                        if room.closed:
                            break
                        session.last_seen = now_mono
                        target_sock = room.sockets.get(target_id)
                    if target_sock is not None:
                        await self._safe_send(target_sock, relay)
                elif msg_type == "media-state":
                    sanitized = sanitize_media_state(frame)
                    with self._lock:
                        if room.closed:
                            break
                        session.media = sanitized
                        session.last_seen = now_mono
                    await self._broadcast(
                        room,
                        {
                            "type": "peer-media",
                            "peerId": session.participant_id,
                            "media": sanitized,
                        },
                        exclude_pid=session.participant_id,
                    )
                elif msg_type == "chat":
                    clean_text = sanitize_chat_text(frame.get("text"))
                    if clean_text is None:
                        await self._safe_send(sock, {"type": "error", "detail": "Invalid chat message"})
                        continue
                    chat_msg = {
                        "id": f"m_{secrets.token_hex(6)}",
                        "senderId": session.participant_id,
                        "senderName": session.name,
                        "text": clean_text,
                        "ts": int(time.time() * 1000),
                    }
                    with self._lock:
                        if room.closed:
                            break
                        session.last_seen = now_mono
                        room.chat_history.append(chat_msg)
                    await self._broadcast(room, {"type": "chat", "message": chat_msg})
                elif msg_type == "leave":
                    explicit_leave = True
                    break
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            exc_name = type(exc).__name__
            if exc_name not in ("WebSocketDisconnect", "EOFError", "ConnectionResetError", "ConnectionClosed"):
                logger.warning("Meet socket closed unexpectedly: %s", exc_name)
        finally:
            should_broadcast_left = False
            with self._lock:
                is_current = room.sockets.get(session.participant_id) is sock
                if is_current:
                    room.sockets.pop(session.participant_id, None)
                    session.last_seen = time.monotonic()
                    if explicit_leave:
                        removed = room.sessions.pop(session.participant_id, None)
                        if removed is not None and room.token_index.get(removed.session_token) == session.participant_id:
                            room.token_index.pop(removed.session_token, None)
                    if not room.closed:
                        should_broadcast_left = True
                # RAM privacy invariant: wipe ephemeral chat immediately when the last socket leaves
                if len(room.sockets) == 0:
                    room.chat_history.clear()
                    if len(room.sessions) == 0 and self._rooms.get(code) is room:
                        self._rooms.pop(code, None)

            if should_broadcast_left:
                await self._broadcast(
                    room,
                    {"type": "peer-left", "peerId": session.participant_id},
                )


meet_hub = MeetHub()
