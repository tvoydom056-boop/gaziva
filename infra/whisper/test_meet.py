from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import importlib.util
import json
import logging
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
import unittest
from typing import Any, Optional
from unittest import mock

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import meet  # noqa: E402
import test_app  # noqa: E402

if not test_app.HAS_REAL_DEPS:
    test_app._install_stdlib_shims()

from fastapi import HTTPException, Request  # noqa: E402

APP_PATH = Path(__file__).resolve().parent / "app.py"
_spec = importlib.util.spec_from_file_location("whisper_app_for_meet_tests", APP_PATH)
assert _spec is not None and _spec.loader is not None
whisper_app = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(whisper_app)


class _LogCaptureHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(self.format(record))


class _FakeMeetSocket:
    """In-memory async MeetSocket for deterministic signaling & chat tests."""

    def __init__(self) -> None:
        self.accepted = False
        self.closed = False
        self.close_code: Optional[int] = None
        self.close_reason: str = ""
        self.sent: list[dict[str, Any]] = []
        self._incoming: asyncio.Queue[Optional[str]] = asyncio.Queue()

    async def accept(self) -> None:
        self.accepted = True

    async def receive_text(self) -> str:
        item = await self._incoming.get()
        if item is None:
            raise EOFError("closed")
        return item

    async def send_json(self, payload: dict[str, Any]) -> None:
        if self.closed:
            raise RuntimeError("socket is closed")
        self.sent.append(payload)

    async def close(self, code: int = 1000, reason: str = "") -> None:
        self.closed = True
        self.close_code = code
        self.close_reason = reason
        await self._incoming.put(None)

    def push_json(self, payload: dict[str, Any]) -> None:
        self._incoming.put_nowait(json.dumps(payload))

    def push_raw(self, raw: str) -> None:
        self._incoming.put_nowait(raw)

    def disconnect(self) -> None:
        self._incoming.put_nowait(None)

    async def wait_for_type(self, msg_type: str, timeout: float = 2.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for msg in self.sent:
                if msg.get("type") == msg_type:
                    return msg
            await asyncio.sleep(0.01)
        raise AssertionError(f"Timed out waiting for message type={msg_type!r}; got={self.sent}")

    def messages_of_type(self, msg_type: str) -> list[dict[str, Any]]:
        return [m for m in self.sent if m.get("type") == msg_type]


class _MeetAsyncTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._db_dir = tempfile.TemporaryDirectory(prefix="gaziva_meet_test_")
        self.db_path = os.path.join(self._db_dir.name, "invites.db")
        self.domain = "chat.gaziva.test"
        self.turn_secret = "super_secret_turn_key_42"
        self._env_patch = mock.patch.dict(
            os.environ,
            {
                "DOMAIN": self.domain,
                "INVITES_DB_PATH": self.db_path,
                "TURN_SHARED_SECRET": self.turn_secret,
                "SYNAPSE_INTERNAL_URL": "http://synapse:8008",
                "SYNAPSE_TIMEOUT_SEC": "2.0",
                "MEET_PREVIEW_RATE_LIMIT_PER_MIN": "30",
                "MEET_JOIN_RATE_LIMIT_PER_MIN": "15",
                "MEET_ICE_RATE_LIMIT_PER_MIN": "20",
            },
            clear=False,
        )
        self._env_patch.start()
        whisper_app.reset_rate_limiters()
        meet.meet_hub.reset()

    def tearDown(self) -> None:
        meet.meet_hub.reset()
        whisper_app.reset_rate_limiters()
        self._env_patch.stop()
        self._db_dir.cleanup()

    def _auth_router(self, users: dict[str, tuple[str, Optional[str]]]) -> Any:
        def handle_get(url: str, headers: dict[str, str]) -> Any:
            auth = headers.get("Authorization", "")
            token = auth[7:] if auth.startswith("Bearer ") else ""
            if url.endswith("/_matrix/client/v3/account/whoami"):
                if token in users:
                    return test_app._json_response(200, {"user_id": users[token][0]})
                return test_app._json_response(401, {"errcode": "M_UNKNOWN_TOKEN"})
            if "/_matrix/client/v3/profile/" in url and url.endswith("/displayname"):
                if token in users and users[token][1] is not None:
                    return test_app._json_response(200, {"displayname": users[token][1]})
                return test_app._json_response(404, {"errcode": "M_NOT_FOUND"})
            raise AssertionError(f"Unexpected GET {url}")

        return test_app._make_router_async_client(get_handler=handle_get)

    def _make_req(
        self,
        *,
        body: Optional[dict[str, Any]] = None,
        client_host: str = "198.51.100.1",
        headers: Optional[dict[str, str]] = None,
    ) -> Request:
        return Request(headers=headers or {}, json_body=body, client_host=client_host)

    async def test_01_room_create_list_revoke_expiry_and_preview_privacy(self) -> None:
        router = self._auth_router(
            {
                "tok_alice": ("@alice:chat.gaziva.test", "Алиса"),
                "tok_bob": ("@bob:chat.gaziva.test", "Боб"),
            }
        )
        with mock.patch.object(whisper_app.httpx, "AsyncClient", router):
            # Missing auth -> 401
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.create_meet_room(self._make_req(body={}), authorization=None)
            self.assertEqual(ctx.exception.status_code, 401)

            # Default room: unlimited lifetime (expires_at == 0) + default title
            r1 = await whisper_app.create_meet_room(
                self._make_req(body={"title": "  \x00\x07  "}),
                authorization="Bearer tok_alice",
            )
            self.assertTrue(meet.MEET_CODE_RE.fullmatch(r1["code"]))
            self.assertEqual(r1["expires_at"], 0)
            self.assertEqual(r1["title"], "Звонок с Алиса")
            self.assertEqual(r1["url"], f"https://{self.domain}/?meet={r1['code']}")
            self.assertEqual(r1["created_by"], "@alice:chat.gaziva.test")
            self.assertEqual(r1["active_count"], 0)
            self.assertEqual(r1["participants"], [])
            self.assertFalse(r1["revoked"])

            # Room with optional expires_days
            r2 = await whisper_app.create_meet_room(
                self._make_req(body={"title": "Созвон\x07 команды", "expires_days": 7}),
                authorization="Bearer tok_alice",
            )
            self.assertEqual(r2["title"], "Созвон команды")
            self.assertEqual(r2["expires_at"] - r2["created_at"], 7 * 86400)

            # Invalid expires_days -> 400
            for bad in (-1, 366, True, "7"):
                with self.assertRaises(HTTPException) as ctx:
                    await whisper_app.create_meet_room(
                        self._make_req(body={"expires_days": bad}),
                        authorization="Bearer tok_alice",
                    )
                self.assertEqual(ctx.exception.status_code, 400)

            # List returns only own rooms
            alice_list = await whisper_app.list_meet_rooms(authorization="Bearer tok_alice")
            self.assertEqual({x["code"] for x in alice_list["rooms"]}, {r1["code"], r2["code"]})
            bob_list = await whisper_app.list_meet_rooms(authorization="Bearer tok_bob")
            self.assertEqual(bob_list["rooms"], [])

            # Public preview does NOT expose created_by Matrix ID
            preview = await whisper_app.preview_meet_room(r1["code"], self._make_req())
            self.assertTrue(preview["valid"])
            self.assertEqual(preview["host_name"], "Алиса")
            self.assertEqual(preview["created_at"], r1["created_at"])
            self.assertEqual(preview["expires_at"], 0)
            self.assertEqual(preview["participants"], [])
            self.assertEqual(preview["max_participants"], meet.MAX_MEET_PARTICIPANTS)
            self.assertNotIn("created_by", preview)
            self.assertNotIn("@alice:chat.gaziva.test", json.dumps(preview, ensure_ascii=False))

            # Unknown code -> 404
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.preview_meet_room("nonexistent_room_999", self._make_req())
            self.assertEqual(ctx.exception.status_code, 404)

            # Wrong owner revoke -> 403
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.delete_meet_room(r1["code"], authorization="Bearer tok_bob")
            self.assertEqual(ctx.exception.status_code, 403)

            # Owner revoke -> 200, then preview returns 410
            deleted = await whisper_app.delete_meet_room(r1["code"], authorization="Bearer tok_alice")
            self.assertEqual(deleted, {"ok": True, "code": r1["code"]})
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.preview_meet_room(r1["code"], self._make_req())
            self.assertEqual(ctx.exception.status_code, 410)

            # Expired room -> 410
            conn = sqlite3.connect(self.db_path)
            try:
                conn.execute(
                    "UPDATE meet_rooms SET expires_at = ? WHERE code = ?",
                    (int(time.time()) - 5, r2["code"]),
                )
                conn.commit()
            finally:
                conn.close()
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.preview_meet_room(r2["code"], self._make_req())
            self.assertEqual(ctx.exception.status_code, 410)

    async def test_02_join_guest_host_invalid_token_and_ice_refresh(self) -> None:
        router = self._auth_router(
            {
                "tok_alice": ("@alice:chat.gaziva.test", "Алиса"),
                "tok_bob": ("@bob:chat.gaziva.test", "Боб"),
            }
        )
        with mock.patch.object(whisper_app.httpx, "AsyncClient", router):
            room = await whisper_app.create_meet_room(
                self._make_req(body={"title": "Встреча"}),
                authorization="Bearer tok_alice",
            )
            code = room["code"]

            # Guest join (no auth)
            guest = await whisper_app.join_meet_room(
                code,
                self._make_req(body={"display_name": "Гость\x00 1"}, client_host="10.0.0.1"),
                authorization=None,
            )
            self.assertFalse(guest["is_host"])
            self.assertEqual(guest["display_name"], "Гость 1")
            self.assertTrue(guest["participant_id"].startswith("p_"))
            self.assertTrue(len(guest["ice_servers"]) == 1)
            self.assertEqual(guest["ice_ttl"], meet.MEET_TURN_TTL_SEC)

            # Host join (matching Matrix token)
            host = await whisper_app.join_meet_room(
                code,
                self._make_req(body={}, client_host="10.0.0.2"),
                authorization="Bearer tok_alice",
            )
            self.assertTrue(host["is_host"])
            self.assertEqual(host["display_name"], "Алиса")

            # Other authenticated Matrix user is NOT host
            other = await whisper_app.join_meet_room(
                code,
                self._make_req(body={}, client_host="10.0.0.3"),
                authorization="Bearer tok_bob",
            )
            self.assertFalse(other["is_host"])

            # Invalid Matrix token gracefully falls back to guest (is_host=False)
            invalid = await whisper_app.join_meet_room(
                code,
                self._make_req(body={"display_name": "Аноним"}, client_host="10.0.0.4"),
                authorization="Bearer syt_bad_token",
            )
            self.assertFalse(invalid["is_host"])
            self.assertEqual(invalid["display_name"], "Аноним")

            # ICE refresh requires valid meet session bearer
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.refresh_meet_ice(code, self._make_req(), authorization=None)
            self.assertEqual(ctx.exception.status_code, 401)
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.refresh_meet_ice(code, self._make_req(), authorization="Bearer wrong")
            self.assertEqual(ctx.exception.status_code, 401)

            refreshed = await whisper_app.refresh_meet_ice(
                code,
                self._make_req(),
                authorization=f"Bearer {guest['session_token']}",
            )
            self.assertEqual(refreshed["ice_ttl"], meet.MEET_TURN_TTL_SEC)
            self.assertEqual(len(refreshed["ice_servers"]), 1)

    async def test_03_max_participants_8_and_reconnect_token_reuse(self) -> None:
        router = self._auth_router({"tok_alice": ("@alice:chat.gaziva.test", "Алиса")})
        with mock.patch.object(whisper_app.httpx, "AsyncClient", router):
            room = await whisper_app.create_meet_room(
                self._make_req(body={"title": "Полная комната"}),
                authorization="Bearer tok_alice",
            )
            code = room["code"]
            sessions = []
            for i in range(meet.MAX_MEET_PARTICIPANTS):
                res = await whisper_app.join_meet_room(
                    code,
                    self._make_req(body={"display_name": f"User {i}"}, client_host=f"10.1.0.{i}"),
                    authorization=None,
                )
                sessions.append(res)

            # 9th distinct participant rejected with 409
            with self.assertRaises(HTTPException) as ctx:
                await whisper_app.join_meet_room(
                    code,
                    self._make_req(body={"display_name": "Extra"}, client_host="10.1.0.99"),
                    authorization=None,
                )
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(ctx.exception.detail, "Комната заполнена")

            # Reconnect token reuses existing slot without leaking
            rejoined = await whisper_app.join_meet_room(
                code,
                self._make_req(
                    body={
                        "display_name": "User 0 Renamed",
                        "reconnect_token": sessions[0]["session_token"],
                    },
                    client_host="10.1.0.100",
                ),
                authorization=None,
            )
            self.assertEqual(rejoined["participant_id"], sessions[0]["participant_id"])
            self.assertEqual(rejoined["display_name"], "User 0 Renamed")
            self.assertNotEqual(rejoined["session_token"], sessions[0]["session_token"])
            # Old token is now invalid
            self.assertIsNone(meet.meet_hub.validate_session(code, sessions[0]["session_token"]))
            self.assertIsNotNone(meet.meet_hub.validate_session(code, rejoined["session_token"]))

    def test_04_generate_meet_ice_servers_hmac_sha1(self) -> None:
        servers, ttl = meet.generate_meet_ice_servers(
            "p_abc123",
            domain="meet.example.org",
            secret="my_turn_secret",
            ttl=3600,
        )
        self.assertEqual(ttl, 3600)
        self.assertEqual(len(servers), 1)
        srv = servers[0]
        self.assertEqual(
            srv["urls"],
            [
                "stun:meet.example.org:3478",
                "turn:meet.example.org:3478?transport=udp",
                "turn:meet.example.org:3478?transport=tcp",
            ],
        )
        expiry_str, user_part = srv["username"].split(":", 1)
        self.assertEqual(user_part, "meet_p_abc123")
        self.assertGreater(int(expiry_str), int(time.time()))
        expected_cred = base64.b64encode(
            hmac.new(b"my_turn_secret", srv["username"].encode("utf-8"), hashlib.sha1).digest()
        ).decode("ascii")
        self.assertEqual(srv["credential"], expected_cred)

        # Empty secret -> []
        empty_servers, empty_ttl = meet.generate_meet_ice_servers(
            "p_abc123",
            domain="meet.example.org",
            secret="   ",
            ttl=1800,
        )
        self.assertEqual(empty_servers, [])
        self.assertEqual(empty_ttl, 1800)

    async def test_05_websocket_signaling_media_ping_chat_and_ram_wipe(self) -> None:
        code = meet.generate_meet_code()
        meet.db_create_meet_room(
            self.db_path,
            code=code,
            title="Тестовый созвон",
            created_by="@alice:chat.gaziva.test",
            created_by_name="Алиса",
            created_at=int(time.time()),
            expires_at=0,
        )
        s_alice = meet.meet_hub.register_session(code, display_name="Алиса", is_host=True, host_name="Алиса")
        s_bob = meet.meet_hub.register_session(code, display_name="Боб", is_host=False, host_name="Алиса")
        s_carol = meet.meet_hub.register_session(code, display_name="Кэрол", is_host=False, host_name="Алиса")

        ws_alice = _FakeMeetSocket()
        ws_bob = _FakeMeetSocket()
        ws_carol = _FakeMeetSocket()

        handler = _LogCaptureHandler()
        handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
        meet_logger = logging.getLogger("gaziva.meet")
        meet_logger.addHandler(handler)

        try:
            # Invalid token -> 4401
            ws_bad = _FakeMeetSocket()
            await meet.meet_hub.serve_socket(code, "bad_token", ws_bad, self.db_path)
            self.assertTrue(ws_bad.accepted)
            self.assertTrue(ws_bad.closed)
            self.assertEqual(ws_bad.close_code, 4401)

            task_a = asyncio.create_task(meet.meet_hub.serve_socket(code, s_alice.session_token, ws_alice, self.db_path))
            welcome_a = await ws_alice.wait_for_type("welcome")
            self.assertEqual(welcome_a["self"]["id"], s_alice.participant_id)
            self.assertTrue(welcome_a["self"]["is_host"])
            self.assertEqual(welcome_a["room"]["title"], "Тестовый созвон")
            self.assertEqual(welcome_a["peers"], [])
            self.assertEqual(welcome_a["chat_history"], [])

            task_b = asyncio.create_task(meet.meet_hub.serve_socket(code, s_bob.session_token, ws_bob, self.db_path))
            welcome_b = await ws_bob.wait_for_type("welcome")
            self.assertEqual(len(welcome_b["peers"]), 1)
            self.assertEqual(welcome_b["peers"][0]["id"], s_alice.participant_id)
            joined_a = await ws_alice.wait_for_type("peer-joined")
            self.assertEqual(joined_a["peer"]["id"], s_bob.participant_id)

            task_c = asyncio.create_task(meet.meet_hub.serve_socket(code, s_carol.session_token, ws_carol, self.db_path))
            await ws_carol.wait_for_type("welcome")

            # list_public_participants never leaks Matrix user_id
            pub = meet.meet_hub.list_public_participants(code)
            self.assertEqual(len(pub), 3)
            self.assertNotIn("@alice:chat.gaziva.test", json.dumps(pub))
            self.assertIn("isHost", pub[0])
            self.assertIn("joinedAt", pub[0])

            # Ping -> pong
            ws_alice.push_json({"type": "ping"})
            pong = await ws_alice.wait_for_type("pong")
            self.assertIsInstance(pong["ts"], int)

            # Signal strictly relayed to target peer only
            secret_sdp = "SECRET_SDP_OFFER_XYZ"
            ws_alice.push_json(
                {
                    "type": "signal",
                    "to": s_bob.participant_id,
                    "description": {"type": "offer", "sdp": secret_sdp},
                }
            )
            sig_bob = await ws_bob.wait_for_type("signal")
            self.assertEqual(sig_bob["from"], s_alice.participant_id)
            self.assertEqual(sig_bob["description"]["sdp"], secret_sdp)
            await asyncio.sleep(0.03)
            self.assertEqual(ws_carol.messages_of_type("signal"), [])

            # Media-state sanitization & broadcast
            ws_bob.push_json(
                {
                    "type": "media-state",
                    "recording": True,
                    "micMuted": 1,
                    "cameraOn": True,
                    "screenOn": False,
                    "cameraStreamId": "cam\x00_" + ("a" * 200),
                    "screenStreamId": 12345,
                }
            )
            media_ev = await ws_alice.wait_for_type("peer-media")
            self.assertEqual(media_ev["peerId"], s_bob.participant_id)
            self.assertIs(media_ev["media"]["recording"], True)
            self.assertIs(media_ev["media"]["micMuted"], True)
            self.assertIs(media_ev["media"]["cameraOn"], True)
            self.assertIs(media_ev["media"]["screenOn"], False)
            self.assertEqual(len(media_ev["media"]["cameraStreamId"]), meet.MAX_MEET_STREAM_ID_LEN)
            self.assertNotIn("\x00", media_ev["media"]["cameraStreamId"])
            self.assertIsNone(media_ev["media"]["screenStreamId"])

            # Chat history capped at 50 messages & broadcast to sender + peers
            for i in range(60):
                ws_alice.push_json({"type": "chat", "text": f"SECRET_MSG_{i}\x07\nстрока"})
            # Wait until Alice receives all 60 chat echoes
            deadline = time.monotonic() + 3.0
            while len(ws_alice.messages_of_type("chat")) < 60 and time.monotonic() < deadline:
                await asyncio.sleep(0.01)
            self.assertEqual(len(ws_alice.messages_of_type("chat")), 60)
            self.assertEqual(len(ws_bob.messages_of_type("chat")), 60)
            last_chat = ws_alice.messages_of_type("chat")[-1]["message"]
            self.assertEqual(last_chat["senderId"], s_alice.participant_id)
            self.assertEqual(last_chat["text"], "SECRET_MSG_59\nстрока")

            # Disconnect last-joined Carol and reconnect with superseded socket (4409)
            ws_carol_2 = _FakeMeetSocket()
            task_c2 = asyncio.create_task(
                meet.meet_hub.serve_socket(code, s_carol.session_token, ws_carol_2, self.db_path)
            )
            welcome_c2 = await ws_carol_2.wait_for_type("welcome")
            bob = next(p for p in welcome_c2["peers"] if p["id"] == s_bob.participant_id)
            self.assertIs(bob["media"]["recording"], True)
            self.assertEqual(len(welcome_c2["chat_history"]), meet.MAX_MEET_CHAT_HISTORY)
            self.assertTrue(welcome_c2["chat_history"][0]["text"].startswith("SECRET_MSG_10"))
            self.assertTrue(ws_carol.closed)
            self.assertEqual(ws_carol.close_code, 4409)
            await ws_alice.wait_for_type("peer-updated")
            await task_c

            # Leave / disconnect all sockets -> chat history wiped immediately from RAM
            ws_alice.push_json({"type": "leave"})
            ws_bob.disconnect()
            ws_carol_2.disconnect()
            await asyncio.gather(task_a, task_b, task_c2)

            # Verify RAM privacy invariant: new join gets empty chat_history
            s_new = meet.meet_hub.register_session(code, display_name="Новый", is_host=False, host_name="Алиса")
            ws_new = _FakeMeetSocket()
            task_new = asyncio.create_task(
                meet.meet_hub.serve_socket(code, s_new.session_token, ws_new, self.db_path)
            )
            welcome_new = await ws_new.wait_for_type("welcome")
            self.assertEqual(welcome_new["chat_history"], [])

            # close_room broadcasts room-closed and closes with 4410
            await meet.meet_hub.close_room(code, reason="Конец")
            await task_new
            closed_ev = await ws_new.wait_for_type("room-closed")
            self.assertEqual(closed_ev["reason"], "Конец")
            self.assertEqual(ws_new.close_code, 4410)
        finally:
            meet_logger.removeHandler(handler)

        combined_logs = "\n".join(handler.messages)
        for sensitive in (code, s_alice.session_token, "SECRET_SDP_OFFER_XYZ", "SECRET_MSG_59", "Алиса"):
            self.assertNotIn(sensitive, combined_logs)


if __name__ == "__main__":
    unittest.main(verbosity=2)
