from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import importlib.util
import io
import json
import logging
import os
import sqlite3
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from typing import Any, Optional
from unittest import mock

# Поддержка запуска unit-тестов как в контейнере (с установленными fastapi/httpx),
# так и локально на чистом Python без внешних пакетов.
HAS_REAL_DEPS = False
try:
    import fastapi  # noqa: F401
    import httpx  # noqa: F401
    from fastapi.testclient import TestClient  # noqa: F401

    HAS_REAL_DEPS = True
except ImportError:
    HAS_REAL_DEPS = False


def _install_stdlib_shims() -> None:
    """Минимальные совместимые заглушки fastapi и httpx для локального запуска без pip install."""
    if "httpx" not in sys.modules:
        httpx_mod = types.ModuleType("httpx")

        class RequestError(Exception):
            pass

        class ConnectError(RequestError):
            pass

        class TimeoutException(RequestError):
            pass

        class Response:
            def __init__(self, status_code: int, json_data: Optional[dict[str, Any]] = None) -> None:
                self.status_code = status_code
                self._json = json_data or {}

            def json(self) -> dict[str, Any]:
                return self._json

        class AsyncClient:
            def __init__(self, timeout: Optional[float] = None) -> None:
                self.timeout = timeout

            async def __aenter__(self) -> "AsyncClient":
                return self

            async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
                return None

            async def get(self, url: str, headers: Optional[dict[str, str]] = None) -> Response:
                raise NotImplementedError("httpx.AsyncClient.get must be mocked in unit tests")

            async def post(
                self,
                url: str,
                headers: Optional[dict[str, str]] = None,
                json: Optional[dict[str, Any]] = None,
            ) -> Response:
                raise NotImplementedError("httpx.AsyncClient.post must be mocked in unit tests")

        httpx_mod.RequestError = RequestError  # type: ignore[attr-defined]
        httpx_mod.ConnectError = ConnectError  # type: ignore[attr-defined]
        httpx_mod.TimeoutException = TimeoutException  # type: ignore[attr-defined]
        httpx_mod.Response = Response  # type: ignore[attr-defined]
        httpx_mod.AsyncClient = AsyncClient  # type: ignore[attr-defined]
        sys.modules["httpx"] = httpx_mod

    if "fastapi" not in sys.modules:
        fastapi_mod = types.ModuleType("fastapi")

        class HTTPException(Exception):
            def __init__(self, status_code: int, detail: str = "") -> None:
                super().__init__(detail)
                self.status_code = status_code
                self.detail = detail

        class FastAPI:
            def __init__(self, **kwargs: Any) -> None:
                self.routes: dict[tuple[str, str], Any] = {}

            def get(self, path: str) -> Any:
                def decorator(fn: Any) -> Any:
                    self.routes[("GET", path)] = fn
                    return fn

                return decorator

            def post(self, path: str) -> Any:
                def decorator(fn: Any) -> Any:
                    self.routes[("POST", path)] = fn
                    return fn

                return decorator

            def delete(self, path: str) -> Any:
                def decorator(fn: Any) -> Any:
                    self.routes[("DELETE", path)] = fn
                    return fn

                return decorator

            def websocket(self, path: str) -> Any:
                def decorator(fn: Any) -> Any:
                    self.routes[("WS", path)] = fn
                    return fn

                return decorator

        class WebSocketDisconnect(Exception):
            def __init__(self, code: int = 1000, reason: str = "") -> None:
                super().__init__(reason)
                self.code = code
                self.reason = reason

        class WebSocket:
            def __init__(self, query_params: Optional[dict[str, str]] = None) -> None:
                self.query_params = dict(query_params or {})

            async def accept(self) -> None:
                return None

            async def receive_text(self) -> str:
                raise WebSocketDisconnect(code=1000)

            async def send_json(self, data: Any) -> None:
                return None

            async def close(self, code: int = 1000, reason: str = "") -> None:
                return None

        class Request:
            def __init__(
                self,
                headers: Optional[dict[str, str]] = None,
                form_data: Optional[dict[str, Any]] = None,
                json_body: Any = None,
                raw_body: Optional[bytes] = None,
                client_host: str = "127.0.0.1",
            ) -> None:
                self.headers = {k.lower(): v for k, v in (headers or {}).items()}
                self._form_data = form_data or {}
                self._json_body = json_body
                self._raw_body = raw_body
                self.client = types.SimpleNamespace(host=client_host)
                self.form_called = False

            async def form(self) -> dict[str, Any]:
                self.form_called = True
                return self._form_data

            async def body(self) -> bytes:
                if self._raw_body is not None:
                    return self._raw_body
                if self._json_body is None:
                    return b""
                return json.dumps(self._json_body).encode("utf-8")

            async def json(self) -> Any:
                if self._raw_body is not None:
                    return json.loads(self._raw_body.decode("utf-8"))
                if self._json_body is None:
                    raise ValueError("Empty JSON body")
                return self._json_body

        def Header(default: Any = None) -> Any:  # noqa: N802
            return default

        def Query(default: Any = None) -> Any:  # noqa: N802
            return default

        fastapi_mod.FastAPI = FastAPI  # type: ignore[attr-defined]
        fastapi_mod.HTTPException = HTTPException  # type: ignore[attr-defined]
        fastapi_mod.Header = Header  # type: ignore[attr-defined]
        fastapi_mod.Query = Query  # type: ignore[attr-defined]
        fastapi_mod.Request = Request  # type: ignore[attr-defined]
        fastapi_mod.WebSocket = WebSocket  # type: ignore[attr-defined]
        fastapi_mod.WebSocketDisconnect = WebSocketDisconnect  # type: ignore[attr-defined]
        sys.modules["fastapi"] = fastapi_mod


if not HAS_REAL_DEPS:
    _install_stdlib_shims()

import httpx  # noqa: E402
from fastapi import HTTPException  # noqa: E402

APP_PATH = Path(__file__).resolve().parent / "app.py"
_spec = importlib.util.spec_from_file_location("whisper_app", APP_PATH)
assert _spec is not None and _spec.loader is not None
whisper_app = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(whisper_app)


class _FakeUploadFile:
    def __init__(self, data: bytes, filename: str = "voice.ogg", content_type: str = "audio/ogg") -> None:
        self._stream = io.BytesIO(data)
        self.filename = filename
        self.content_type = content_type
        self.closed = False

    async def read(self, size: int = -1) -> bytes:
        return self._stream.read(size)

    async def close(self) -> None:
        self.closed = True


class _SimpleResponse:
    def __init__(self, status_code: int, payload: dict[str, Any]) -> None:
        self.status_code = status_code
        self._payload = payload

    def json(self) -> dict[str, Any]:
        return self._payload


class _LocalAdapterClient:
    """Адаптер вызова реальных обработчиков whisper_app, когда FastAPI TestClient не установлен."""

    def __init__(self) -> None:
        self.last_request: Any = None
        self._loop = asyncio.new_event_loop()
        self._loop_thread = threading.Thread(
            target=self._loop.run_forever,
            name="whisper_test_loop",
            daemon=True,
        )
        self._loop_thread.start()

    def _run(self, coro: Any) -> Any:
        fut = asyncio.run_coroutine_threadsafe(coro, self._loop)
        return fut.result(timeout=10.0)

    def close(self) -> None:
        try:
            self._run(whisper_app.cancel_all_push_tests())
        except Exception:
            pass
        self._loop.call_soon_threadsafe(self._loop.stop)
        self._loop_thread.join(timeout=3.0)
        self._loop.close()

    @staticmethod
    def _extract_auth(headers: Optional[dict[str, str]]) -> Optional[str]:
        if not headers:
            return None
        for k, v in headers.items():
            if k.lower() == "authorization":
                return v
        return None

    def get(
        self,
        path: str,
        headers: Optional[dict[str, str]] = None,
    ) -> _SimpleResponse:
        from fastapi import Request  # type: ignore[attr-defined]

        hdrs = headers or {}
        auth = self._extract_auth(hdrs)
        req = Request(headers=hdrs)
        self.last_request = req

        try:
            if path == "/health":
                return _SimpleResponse(200, self._run(whisper_app.health()))
            if path == "/api/invites":
                return _SimpleResponse(200, self._run(whisper_app.list_invites(authorization=auth)))
            if path.startswith("/api/invites/"):
                rest = path[len("/api/invites/"):]
                if rest.endswith("/preview"):
                    code = rest[:-len("/preview")]
                else:
                    code = rest
                return _SimpleResponse(200, self._run(whisper_app.preview_invite(code=code, request=req)))
            return _SimpleResponse(404, {"detail": "Not Found"})
        except HTTPException as exc:
            return _SimpleResponse(exc.status_code, {"detail": exc.detail})

    def post(
        self,
        path: str,
        headers: Optional[dict[str, str]] = None,
        files: Optional[dict[str, tuple[str, bytes, str]]] = None,
        data: Optional[dict[str, str]] = None,
        params: Optional[dict[str, str]] = None,
        json: Any = None,
        content: Optional[bytes] = None,
    ) -> _SimpleResponse:
        from fastapi import Request  # type: ignore[attr-defined]

        hdrs = headers or {}
        auth = self._extract_auth(hdrs)

        form_dict: dict[str, Any] = dict(data or {})
        if files and "file" in files:
            fname, file_bytes, ctype = files["file"]
            form_dict["file"] = _FakeUploadFile(file_bytes, filename=fname, content_type=ctype)

        req = Request(headers=hdrs, form_data=form_dict, json_body=json, raw_body=content)
        self.last_request = req
        language = (params or {}).get("language")

        try:
            if path == "/api/transcribe":
                payload = self._run(
                    whisper_app.transcribe(request=req, authorization=auth, language=language)
                )
                return _SimpleResponse(200, payload)
            if path == "/api/invites":
                payload = self._run(
                    whisper_app.create_invite(request=req, authorization=auth)
                )
                return _SimpleResponse(200, payload)
            if path == "/api/register":
                payload = self._run(
                    whisper_app.register_with_invite(request=req)
                )
                return _SimpleResponse(200, payload)
            if path == "/api/push-test":
                payload = self._run(
                    whisper_app.push_test(request=req, authorization=auth)
                )
                return _SimpleResponse(200, payload)
            return _SimpleResponse(404, {"detail": "Not Found"})
        except HTTPException as exc:
            return _SimpleResponse(exc.status_code, {"detail": exc.detail})

    def delete(
        self,
        path: str,
        headers: Optional[dict[str, str]] = None,
    ) -> _SimpleResponse:
        hdrs = headers or {}
        auth = self._extract_auth(hdrs)
        try:
            if path.startswith("/api/invites/"):
                code = path[len("/api/invites/"):]
                payload = self._run(
                    whisper_app.delete_invite(code=code, authorization=auth)
                )
                return _SimpleResponse(200, payload)
            return _SimpleResponse(404, {"detail": "Not Found"})
        except HTTPException as exc:
            return _SimpleResponse(exc.status_code, {"detail": exc.detail})


class _LogCaptureHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(self.format(record))


def _make_mock_async_client(
    *,
    status_code: Optional[int] = None,
    side_effect: Optional[Exception] = None,
) -> Any:
    class MockAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "MockAsyncClient":
            return self

        async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
            return None

        async def get(self, url: str, headers: Optional[dict[str, str]] = None) -> Any:
            if side_effect is not None:
                raise side_effect
            resp = mock.MagicMock()
            resp.status_code = status_code
            return resp

    return MockAsyncClient


def _make_router_async_client(
    *,
    get_handler: Any = None,
    post_handler: Any = None,
) -> Any:
    class RouterAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> "RouterAsyncClient":
            return self

        async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
            return None

        async def get(self, url: str, headers: Optional[dict[str, str]] = None) -> Any:
            if get_handler is None:
                raise AssertionError(f"Unexpected GET {url}")
            return get_handler(url, headers or {})

        async def post(
            self,
            url: str,
            headers: Optional[dict[str, str]] = None,
            json: Optional[dict[str, Any]] = None,
        ) -> Any:
            if post_handler is None:
                raise AssertionError(f"Unexpected POST {url}")
            return post_handler(url, headers or {}, json)

    return RouterAsyncClient


def _json_response(status_code: int, payload: Optional[dict[str, Any]] = None) -> Any:
    resp = mock.MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload if payload is not None else {}
    return resp


class WhisperServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir_obj = tempfile.TemporaryDirectory(prefix="gaziva_whisper_test_")
        self.tmp_dir = self._tmp_dir_obj.name
        self._db_dir_obj = tempfile.TemporaryDirectory(prefix="gaziva_invites_db_")
        self.db_path = os.path.join(self._db_dir_obj.name, "invites.db")
        self.shared_secret = "test_shared_secret_gaziva_v3_999"
        self.domain = "chat.gaziva.test"

        self._env_patch = mock.patch.dict(
            os.environ,
            {
                "WHISPER_TEMP_DIR": self.tmp_dir,
                "MAX_AUDIO_BYTES": str(1024 * 1024),
                "SYNAPSE_INTERNAL_URL": "http://synapse:8008",
                "SYGNAL_INTERNAL_URL": "http://sygnal:5000",
                "SYNAPSE_TIMEOUT_SEC": "2.0",
                "SYNAPSE_REGISTRATION_SHARED_SECRET": self.shared_secret,
                "DOMAIN": self.domain,
                "INVITES_DB_PATH": self.db_path,
                "REGISTER_RATE_LIMIT_PER_MIN": "5",
                "PREVIEW_RATE_LIMIT_PER_MIN": "20",
                "PUSH_TEST_RATE_LIMIT_PER_MIN": "10",
            },
            clear=False,
        )
        self._env_patch.start()
        whisper_app.reset_rate_limiters()

        if HAS_REAL_DEPS:
            from fastapi.testclient import TestClient

            self.client: Any = TestClient(whisper_app.app)
            self.client.__enter__()
        else:
            self.client = _LocalAdapterClient()

    def tearDown(self) -> None:
        if HAS_REAL_DEPS:
            self.client.__exit__(None, None, None)
        elif hasattr(self.client, "close"):
            self.client.close()
        whisper_app._active_push_tests.clear()
        whisper_app._active_push_test_rooms.clear()
        whisper_app.reset_rate_limiters()
        self._env_patch.stop()
        self._tmp_dir_obj.cleanup()
        self._db_dir_obj.cleanup()

    def _remaining_tmp_files(self) -> list[str]:
        return os.listdir(self.tmp_dir)

    def _read_invite_row(self, code: str) -> Optional[dict[str, Any]]:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        try:
            row = conn.execute("SELECT * FROM invites WHERE code = ?", (code,)).fetchone()
            return dict(row) if row is not None else None
        finally:
            conn.close()

    def _make_auth_router(self, users: dict[str, tuple[str, Optional[str]]]) -> Any:
        """users: token -> (user_id, displayname_or_none)"""

        def handle_get(url: str, headers: dict[str, str]) -> Any:
            auth = headers.get("Authorization", "")
            token = auth[7:] if auth.startswith("Bearer ") else ""
            if url.endswith("/_matrix/client/v3/account/whoami"):
                if token in users:
                    return _json_response(200, {"user_id": users[token][0]})
                return _json_response(401, {"errcode": "M_UNKNOWN_TOKEN"})
            if "/_matrix/client/v3/profile/" in url and url.endswith("/displayname"):
                if token in users and users[token][1] is not None:
                    return _json_response(200, {"displayname": users[token][1]})
                return _json_response(404, {"errcode": "M_NOT_FOUND"})
            raise AssertionError(f"Unexpected GET {url}")

        return _make_router_async_client(get_handler=handle_get)

    def _create_invite_as(
        self,
        *,
        token: str = "tok_alice",
        user_id: str = "@alice:chat.gaziva.test",
        displayname: Optional[str] = "Алиса",
        body: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        mock_cls = self._make_auth_router({token: (user_id, displayname)})
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_cls):
            resp = self.client.post(
                "/api/invites",
                headers={"Authorization": f"Bearer {token}"},
                json=body if body is not None else {},
            )
        self.assertEqual(resp.status_code, 200)
        return resp.json()

    # =========================================================================
    # Тесты v2 (7 тестов без регрессий)
    # =========================================================================

    def test_00_health_returns_ok(self) -> None:
        resp = self.client.get("/health")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"status": "ok"})

    def test_01_missing_authorization_returns_401(self) -> None:
        with mock.patch.object(whisper_app.httpx, "AsyncClient") as mocked_http:
            resp = self.client.post(
                "/api/transcribe",
                files={"file": ("voice.ogg", b"OggSfake", "audio/ogg")},
            )
            self.assertEqual(resp.status_code, 401)
            mocked_http.assert_not_called()
            if isinstance(self.client, _LocalAdapterClient):
                self.assertFalse(self.client.last_request.form_called)

            resp_bad_scheme = self.client.post(
                "/api/transcribe",
                headers={"Authorization": "Basic dXNlcjpwYXNz"},
                files={"file": ("voice.ogg", b"OggSfake", "audio/ogg")},
            )
            self.assertEqual(resp_bad_scheme.status_code, 401)
            mocked_http.assert_not_called()
            if isinstance(self.client, _LocalAdapterClient):
                self.assertFalse(self.client.last_request.form_called)

        self.assertEqual(self._remaining_tmp_files(), [])

    def test_02_invalid_token_returns_401(self) -> None:
        mock_cls = _make_mock_async_client(status_code=401)
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_cls):
            resp = self.client.post(
                "/api/transcribe",
                headers={"Authorization": "Bearer syt_invalid_token"},
                files={"file": ("voice.ogg", b"OggSfake", "audio/ogg")},
            )
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(self._remaining_tmp_files(), [])

    def test_03_synapse_unavailable_returns_503(self) -> None:
        err = httpx.ConnectError("Connection refused")
        mock_cls = _make_mock_async_client(side_effect=err)
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_cls):
            resp = self.client.post(
                "/api/transcribe",
                headers={"Authorization": "Bearer syt_valid_token"},
                files={"file": ("voice.ogg", b"OggSfake", "audio/ogg")},
            )
        self.assertEqual(resp.status_code, 503)
        self.assertEqual(self._remaining_tmp_files(), [])

    def test_04_file_over_limit_returns_413_and_deletes_tmp(self) -> None:
        mock_cls = _make_mock_async_client(status_code=200)
        # Лимит 1024 байта, отправляем 4096 байт — гарантированно срабатывает потоковый контроль
        with mock.patch.dict(os.environ, {"MAX_AUDIO_BYTES": "1024"}), mock.patch.object(
            whisper_app.httpx, "AsyncClient", mock_cls
        ):
            resp = self.client.post(
                "/api/transcribe",
                headers={"Authorization": "Bearer syt_valid_token"},
                files={"file": ("large.ogg", b"x" * 4096, "audio/ogg")},
            )
        self.assertEqual(resp.status_code, 413)
        self.assertEqual(self._remaining_tmp_files(), [])

    def test_05_valid_request_returns_200_and_deletes_tmp(self) -> None:
        mock_cls = _make_mock_async_client(status_code=200)
        seg1 = types.SimpleNamespace(text=" Привет, ")
        seg2 = types.SimpleNamespace(text="мир! ")
        info = types.SimpleNamespace(language="ru")
        fake_model = mock.MagicMock()
        seen_paths: list[str] = []

        def fake_transcribe(path: str, **kwargs: Any) -> tuple[list[Any], Any]:
            seen_paths.append(path)
            self.assertTrue(os.path.exists(path), "Temp file must exist during inference")
            self.assertTrue(kwargs.get("vad_filter"))
            return [seg1, seg2], info

        fake_model.transcribe.side_effect = fake_transcribe

        handler = _LogCaptureHandler()
        handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
        root_logger = logging.getLogger()
        app_logger = logging.getLogger("gaziva.whisper")
        root_logger.addHandler(handler)
        app_logger.addHandler(handler)
        try:
            with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_cls), mock.patch.object(
                whisper_app, "get_model", return_value=fake_model
            ):
                resp = self.client.post(
                    "/api/transcribe",
                    headers={"Authorization": "Bearer syt_valid_token"},
                    files={"file": ("secret_voice_note.ogg", b"OggS\x00\x02audio", "audio/ogg")},
                )
        finally:
            root_logger.removeHandler(handler)
            app_logger.removeHandler(handler)

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json(), {"text": "Привет, мир!", "language": "ru"})
        self.assertEqual(len(seen_paths), 1)
        self.assertFalse(os.path.exists(seen_paths[0]))
        self.assertNotIn("secret_voice_note", os.path.basename(seen_paths[0]))
        self.assertEqual(self._remaining_tmp_files(), [])
        combined_logs = "\n".join(handler.messages)
        self.assertNotIn("syt_valid_token", combined_logs)
        self.assertNotIn("Привет", combined_logs)
        self.assertNotIn("secret_voice_note", combined_logs)

    def test_06_inference_error_returns_500_cleans_tmp_and_no_leaks_in_logs(self) -> None:
        secret_token = "syt_SUPER_SECRET_TOKEN_987654"
        secret_filename = "private_diary_2026_secret.ogg"
        secret_transcript = "КОДОВОЕ_СЛОВО_НЕ_ЛОГИРОВАТЬ"

        mock_cls = _make_mock_async_client(status_code=200)
        fake_model = mock.MagicMock()
        fake_model.transcribe.side_effect = RuntimeError(
            f"ffmpeg crash token={secret_token} text={secret_transcript}"
        )

        handler = _LogCaptureHandler()
        handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
        root_logger = logging.getLogger()
        app_logger = logging.getLogger("gaziva.whisper")
        root_logger.addHandler(handler)
        app_logger.addHandler(handler)
        try:
            with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_cls), mock.patch.object(
                whisper_app, "get_model", return_value=fake_model
            ):
                resp = self.client.post(
                    "/api/transcribe",
                    headers={"Authorization": f"Bearer {secret_token}"},
                    files={"file": (secret_filename, b"OggS\x00\x02corrupted", "audio/ogg")},
                )
        finally:
            root_logger.removeHandler(handler)
            app_logger.removeHandler(handler)

        self.assertEqual(resp.status_code, 500)
        body = resp.json()
        self.assertEqual(body, {"detail": "Transcription failed"})
        body_str = str(body)
        self.assertNotIn("Traceback", body_str)
        self.assertNotIn(secret_token, body_str)
        self.assertNotIn(secret_transcript, body_str)
        self.assertNotIn(secret_filename, body_str)

        # Временный файл обязан быть удалён в finally
        self.assertEqual(self._remaining_tmp_files(), [])

        # В логах не должно быть токена, текста расшифровки и исходного имени файла
        combined_logs = "\n".join(handler.messages)
        self.assertIn("Transcription failed: RuntimeError", combined_logs)
        self.assertNotIn(secret_token, combined_logs)
        self.assertNotIn(secret_transcript, combined_logs)
        self.assertNotIn(secret_filename, combined_logs)

    # =========================================================================
    # Тесты v3 (Invite-Only Registration API)
    # =========================================================================

    def test_07_invites_auth_401_and_503(self) -> None:
        # Без заголовка Authorization -> 401 без обращений к Synapse
        with mock.patch.object(whisper_app.httpx, "AsyncClient") as mocked_http:
            self.assertEqual(self.client.post("/api/invites", json={}).status_code, 401)
            self.assertEqual(self.client.get("/api/invites").status_code, 401)
            self.assertEqual(self.client.delete("/api/invites/somecode").status_code, 401)
            mocked_http.assert_not_called()

        # Невалидный токен -> 401
        invalid_cls = _make_mock_async_client(status_code=401)
        with mock.patch.object(whisper_app.httpx, "AsyncClient", invalid_cls):
            hdr = {"Authorization": "Bearer syt_bad_token"}
            self.assertEqual(self.client.post("/api/invites", headers=hdr, json={}).status_code, 401)
            self.assertEqual(self.client.get("/api/invites", headers=hdr).status_code, 401)
            self.assertEqual(self.client.delete("/api/invites/somecode", headers=hdr).status_code, 401)

        # Synapse недоступен -> 503 (без fail-open)
        down_cls = _make_mock_async_client(side_effect=httpx.ConnectError("down"))
        with mock.patch.object(whisper_app.httpx, "AsyncClient", down_cls):
            hdr = {"Authorization": "Bearer syt_valid_token"}
            self.assertEqual(self.client.post("/api/invites", headers=hdr, json={}).status_code, 503)
            self.assertEqual(self.client.get("/api/invites", headers=hdr).status_code, 503)
            self.assertEqual(self.client.delete("/api/invites/somecode", headers=hdr).status_code, 503)

    def test_08_create_list_delete_invites_and_ownership(self) -> None:
        router = self._make_auth_router(
            {
                "tok_alice": ("@alice:chat.gaziva.test", "Алиса"),
                "tok_bob": ("@bob:chat.gaziva.test", None),
            }
        )

        with mock.patch.object(whisper_app.httpx, "AsyncClient", router):
            # Проверка границ max_uses (1..10) и expires_days (1..30)
            for bad_body in (
                {"max_uses": 0},
                {"max_uses": 11},
                {"max_uses": True},
                {"expires_days": 0},
                {"expires_days": 31},
                {"expires_days": False},
            ):
                bad_resp = self.client.post(
                    "/api/invites",
                    headers={"Authorization": "Bearer tok_alice"},
                    json=bad_body,
                )
                self.assertEqual(bad_resp.status_code, 400, f"Expected 400 for {bad_body}")

            # Создание инвайта Alice с параметрами
            alice_resp = self.client.post(
                "/api/invites",
                headers={"Authorization": "Bearer tok_alice"},
                json={"max_uses": 3, "expires_days": 14},
            )
            self.assertEqual(alice_resp.status_code, 200)
            alice_inv = alice_resp.json()
            self.assertGreaterEqual(len(alice_inv["code"]), 16)
            self.assertEqual(
                alice_inv["url"],
                f"https://{self.domain}/?invite={alice_inv['code']}",
            )
            self.assertEqual(alice_inv["created_by"], "@alice:chat.gaziva.test")
            self.assertEqual(alice_inv["created_by_name"], "Алиса")
            self.assertEqual(alice_inv["max_uses"], 3)
            self.assertEqual(alice_inv["uses_count"], 0)
            self.assertFalse(alice_inv["revoked"])
            self.assertEqual(alice_inv["expires_at"] - alice_inv["created_at"], 14 * 86400)

            # Создание инвайта Bob с дефолтами и фолбеком displayname -> localpart
            bob_resp = self.client.post(
                "/api/invites",
                headers={"Authorization": "Bearer tok_bob"},
                json={},
            )
            self.assertEqual(bob_resp.status_code, 200)
            bob_inv = bob_resp.json()
            self.assertEqual(bob_inv["created_by"], "@bob:chat.gaziva.test")
            self.assertEqual(bob_inv["created_by_name"], "bob")
            self.assertEqual(bob_inv["max_uses"], 1)
            self.assertEqual(bob_inv["expires_at"] - bob_inv["created_at"], 7 * 86400)

            # GET /api/invites возвращает ТОЛЬКО свои инвайты
            alice_list = self.client.get(
                "/api/invites",
                headers={"Authorization": "Bearer tok_alice"},
            )
            self.assertEqual(alice_list.status_code, 200)
            alice_codes = [i["code"] for i in alice_list.json()["invites"]]
            self.assertEqual(alice_codes, [alice_inv["code"]])

            # DELETE чужого инвайта -> 403
            forbid_resp = self.client.delete(
                f"/api/invites/{bob_inv['code']}",
                headers={"Authorization": "Bearer tok_alice"},
            )
            self.assertEqual(forbid_resp.status_code, 403)

            # DELETE несуществующего -> 404
            missing_resp = self.client.delete(
                "/api/invites/does_not_exist_123",
                headers={"Authorization": "Bearer tok_alice"},
            )
            self.assertEqual(missing_resp.status_code, 404)

            # DELETE своего -> 200
            del_resp = self.client.delete(
                f"/api/invites/{alice_inv['code']}",
                headers={"Authorization": "Bearer tok_alice"},
            )
            self.assertEqual(del_resp.status_code, 200)
            self.assertEqual(del_resp.json(), {"ok": True, "code": alice_inv["code"]})

            row = self._read_invite_row(alice_inv["code"])
            self.assertIsNotNone(row)
            assert row is not None
            self.assertEqual(row["revoked"], 1)

    def test_09_preview_invite_states(self) -> None:
        # Несуществующий -> 404
        self.assertEqual(self.client.get("/api/invites/nonexistent_code").status_code, 404)

        inv = self._create_invite_as(body={"max_uses": 2, "expires_days": 5})
        code = inv["code"]

        # Валидный (основной путь и /preview) -> 200
        for path in (f"/api/invites/{code}", f"/api/invites/{code}/preview"):
            resp = self.client.get(path)
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertTrue(data["valid"])
            self.assertEqual(data["code"], code)
            self.assertEqual(data["inviter_name"], "Алиса")
            self.assertEqual(data["inviter_id"], "@alice:chat.gaziva.test")
            self.assertEqual(data["server_name"], self.domain)
            self.assertEqual(data["remaining_uses"], 2)
            self.assertEqual(data["expires_at"], inv["expires_at"])

        # Отозванный -> 410
        router = self._make_auth_router({"tok_alice": ("@alice:chat.gaziva.test", "Алиса")})
        with mock.patch.object(whisper_app.httpx, "AsyncClient", router):
            self.assertEqual(
                self.client.delete(
                    f"/api/invites/{code}",
                    headers={"Authorization": "Bearer tok_alice"},
                ).status_code,
                200,
            )
        self.assertEqual(self.client.get(f"/api/invites/{code}").status_code, 410)

        # Истёкший -> 410
        exp_inv = self._create_invite_as()
        conn = sqlite3.connect(self.db_path)
        try:
            conn.execute(
                "UPDATE invites SET expires_at = ? WHERE code = ?",
                (int(time.time()) - 10, exp_inv["code"]),
            )
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(self.client.get(f"/api/invites/{exp_inv['code']}").status_code, 410)

        # Исчерпанный -> 410
        used_inv = self._create_invite_as(body={"max_uses": 1})
        conn = sqlite3.connect(self.db_path)
        try:
            conn.execute(
                "UPDATE invites SET uses_count = 1 WHERE code = ?",
                (used_inv["code"],),
            )
            conn.commit()
        finally:
            conn.close()
        self.assertEqual(self.client.get(f"/api/invites/{used_inv['code']}").status_code, 410)

    def test_10_register_validation_and_invalid_invites(self) -> None:
        inv = self._create_invite_as()
        code = inv["code"]

        invalid_payloads = [
            {"invite_code": "", "username": "valid_user", "password": "StrongPassword123"},
            {"invite_code": code, "username": "a", "password": "StrongPassword123"},
            {"invite_code": code, "username": "UpperCase", "password": "StrongPassword123"},
            {"invite_code": code, "username": "bad space", "password": "StrongPassword123"},
            {"invite_code": code, "username": "bad$char", "password": "StrongPassword123"},
            {"invite_code": code, "username": "u" * 33, "password": "StrongPassword123"},
            {"invite_code": code, "username": "valid_user", "password": "short7!"},
            {"invite_code": code, "username": "valid_user", "password": "x" * 257},
            {
                "invite_code": code,
                "username": "valid_user",
                "password": "StrongPassword123",
                "display_name": "A" * 65,
            },
        ]

        for idx, body in enumerate(invalid_payloads):
            resp = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": f"10.10.0.{idx + 1}"},
                json=body,
            )
            self.assertEqual(resp.status_code, 400, f"Expected 400 for payload #{idx}: {body}")

        # Несуществующий инвайт -> 404
        resp_404 = self.client.post(
            "/api/register",
            headers={"X-Forwarded-For": "10.10.1.1"},
            json={
                "invite_code": "no_such_invite_code",
                "username": "new_user",
                "password": "StrongPassword123",
            },
        )
        self.assertEqual(resp_404.status_code, 404)

        # Отозванный инвайт -> 410
        router = self._make_auth_router({"tok_alice": ("@alice:chat.gaziva.test", "Алиса")})
        with mock.patch.object(whisper_app.httpx, "AsyncClient", router):
            self.client.delete(f"/api/invites/{code}", headers={"Authorization": "Bearer tok_alice"})

        resp_410 = self.client.post(
            "/api/register",
            headers={"X-Forwarded-For": "10.10.1.2"},
            json={
                "invite_code": code,
                "username": "new_user",
                "password": "StrongPassword123",
            },
        )
        self.assertEqual(resp_410.status_code, 410)

    def test_11_register_success_hmac_notadmin_and_uses_increment(self) -> None:
        inv = self._create_invite_as(body={"max_uses": 2})
        code = inv["code"]
        nonce_value = "synapse_nonce_abc123"
        password_value = "MySecretPass!2026"
        captured_posts: list[tuple[str, dict[str, Any]]] = []

        def handle_get(url: str, headers: dict[str, str]) -> Any:
            self.assertEqual(url, "http://synapse:8008/_synapse/admin/v1/register")
            return _json_response(200, {"nonce": nonce_value})

        def handle_post(url: str, headers: dict[str, str], payload: dict[str, Any]) -> Any:
            captured_posts.append((url, payload))
            return _json_response(
                200,
                {
                    "user_id": "@ivan_01:chat.gaziva.test",
                    "access_token": "syt_must_not_be_returned",
                },
            )

        synapse_mock = _make_router_async_client(get_handler=handle_get, post_handler=handle_post)
        with mock.patch.object(whisper_app.httpx, "AsyncClient", synapse_mock):
            resp = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": "198.51.100.1"},
                json={
                    "invite_code": code,
                    "username": "ivan_01",
                    "password": password_value,
                    "display_name": "  Иван\x00\x07Петров\n  ",
                },
            )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(
            body,
            {
                "user_id": "@ivan_01:chat.gaziva.test",
                "inviter_id": "@alice:chat.gaziva.test",
                "inviter_name": "Алиса",
            },
        )
        self.assertNotIn("password", body)
        self.assertNotIn("access_token", body)
        self.assertNotIn("mac", body)

        self.assertEqual(len(captured_posts), 1)
        post_url, sent = captured_posts[0]
        self.assertEqual(post_url, "http://synapse:8008/_synapse/admin/v1/register")
        self.assertIs(sent["admin"], False)
        self.assertEqual(sent["nonce"], nonce_value)
        self.assertEqual(sent["username"], "ivan_01")
        self.assertEqual(sent["password"], password_value)
        self.assertEqual(sent["displayname"], "ИванПетров")

        expected_mac = hmac.new(
            self.shared_secret.encode("utf-8"),
            f"{nonce_value}\0ivan_01\0{password_value}\0notadmin".encode("utf-8"),
            hashlib.sha1,
        ).hexdigest()
        self.assertEqual(sent["mac"], expected_mac)

        row = self._read_invite_row(code)
        assert row is not None
        self.assertEqual(row["uses_count"], 1)

        preview = self.client.get(f"/api/invites/{code}")
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.json()["remaining_uses"], 1)

    def test_12_register_rollback_on_synapse_errors(self) -> None:
        inv = self._create_invite_as(body={"max_uses": 1})
        code = inv["code"]

        # 1) M_USER_IN_USE (400) -> 409 + откат uses_count до 0
        mock_in_use = _make_router_async_client(
            get_handler=lambda url, h: _json_response(200, {"nonce": "n1"}),
            post_handler=lambda url, h, p: _json_response(400, {"errcode": "M_USER_IN_USE"}),
        )
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_in_use):
            resp = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": "198.51.100.21"},
                json={"invite_code": code, "username": "taken_user", "password": "Password1234"},
            )
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(self._read_invite_row(code)["uses_count"], 0)  # type: ignore[index]

        # 2) Ошибка Synapse 500 -> 502 + откат uses_count до 0
        mock_500 = _make_router_async_client(
            get_handler=lambda url, h: _json_response(200, {"nonce": "n2"}),
            post_handler=lambda url, h, p: _json_response(500, {"error": "internal"}),
        )
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_500):
            resp = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": "198.51.100.22"},
                json={"invite_code": code, "username": "retry_user", "password": "Password1234"},
            )
        self.assertEqual(resp.status_code, 502)
        self.assertEqual(self._read_invite_row(code)["uses_count"], 0)  # type: ignore[index]

        # 3) TimeoutException -> 503 + откат uses_count до 0
        mock_timeout = _make_mock_async_client(side_effect=httpx.TimeoutException("timed out"))
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_timeout):
            resp = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": "198.51.100.23"},
                json={"invite_code": code, "username": "retry_user", "password": "Password1234"},
            )
        self.assertEqual(resp.status_code, 503)
        self.assertEqual(self._read_invite_row(code)["uses_count"], 0)  # type: ignore[index]

        # 4) Пустой SYNAPSE_REGISTRATION_SHARED_SECRET -> 503 + откат uses_count до 0
        with mock.patch.dict(os.environ, {"SYNAPSE_REGISTRATION_SHARED_SECRET": ""}):
            resp = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": "198.51.100.24"},
                json={"invite_code": code, "username": "retry_user", "password": "Password1234"},
            )
        self.assertEqual(resp.status_code, 503)
        self.assertEqual(self._read_invite_row(code)["uses_count"], 0)  # type: ignore[index]

    def test_13_register_race_condition_max_uses_1(self) -> None:
        inv = self._create_invite_as(body={"max_uses": 1})
        code = inv["code"]
        barrier = threading.Barrier(2)
        post_counter_lock = threading.Lock()
        synapse_post_calls = 0

        def handle_get(url: str, headers: dict[str, str]) -> Any:
            return _json_response(200, {"nonce": "race_nonce"})

        def handle_post(url: str, headers: dict[str, str], payload: dict[str, Any]) -> Any:
            nonlocal synapse_post_calls
            with post_counter_lock:
                synapse_post_calls += 1
            time.sleep(0.05)
            return _json_response(200, {"user_id": f"@{payload['username']}:{self.domain}"})

        synapse_mock = _make_router_async_client(get_handler=handle_get, post_handler=handle_post)

        def worker(idx: int) -> int:
            barrier.wait()
            resp = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": f"203.0.113.{50 + idx}"},
                json={
                    "invite_code": code,
                    "username": f"racer_{idx}",
                    "password": "RacePassword123",
                },
            )
            return resp.status_code

        with mock.patch.object(whisper_app.httpx, "AsyncClient", synapse_mock):
            with ThreadPoolExecutor(max_workers=2) as pool:
                statuses = sorted(pool.map(worker, [1, 2]))

        self.assertEqual(statuses, [200, 410])
        self.assertEqual(synapse_post_calls, 1)
        row = self._read_invite_row(code)
        assert row is not None
        self.assertEqual(row["uses_count"], 1)

    def test_14_rate_limiting_preview_and_register(self) -> None:
        inv = self._create_invite_as(body={"max_uses": 5})
        code = inv["code"]

        with mock.patch.dict(
            os.environ,
            {"PREVIEW_RATE_LIMIT_PER_MIN": "3", "REGISTER_RATE_LIMIT_PER_MIN": "2"},
        ):
            whisper_app.reset_rate_limiters()

            # Превью: 3 успешных с одного IP, 4-й -> 429
            for _ in range(3):
                r = self.client.get(
                    f"/api/invites/{code}",
                    headers={"X-Forwarded-For": "203.0.113.10, 10.0.0.1"},
                )
                self.assertEqual(r.status_code, 200)

            r_limited = self.client.get(
                f"/api/invites/{code}",
                headers={"X-Forwarded-For": "203.0.113.10, 10.0.0.2"},
            )
            self.assertEqual(r_limited.status_code, 429)

            # Другой IP не затронут
            r_other = self.client.get(
                f"/api/invites/{code}",
                headers={"X-Forwarded-For": "203.0.113.11"},
            )
            self.assertEqual(r_other.status_code, 200)

            # Регистрация: 2 попытки с одного IP (даже ошибочных по валидации), 3-я -> 429
            for _ in range(2):
                r = self.client.post(
                    "/api/register",
                    headers={"X-Forwarded-For": "198.51.100.77"},
                    json={"invite_code": "bad", "username": "x", "password": "123"},
                )
                self.assertEqual(r.status_code, 400)

            r_reg_limited = self.client.post(
                "/api/register",
                headers={"X-Forwarded-For": "198.51.100.77"},
                json={"invite_code": code, "username": "good_user", "password": "GoodPassword123"},
            )
            self.assertEqual(r_reg_limited.status_code, 429)

    def test_15_no_secrets_leaked_in_logs(self) -> None:
        secret_token = "syt_TOP_SECRET_BEARER_TOKEN_111"
        secret_password = "UltraSecretPassword_XYZ_987"
        nonce_value = "nonce_leak_check"
        expected_mac = hmac.new(
            self.shared_secret.encode("utf-8"),
            f"{nonce_value}\0leaktest\0{secret_password}\0notadmin".encode("utf-8"),
            hashlib.sha1,
        ).hexdigest()

        handler = _LogCaptureHandler()
        handler.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
        root_logger = logging.getLogger()
        app_logger = logging.getLogger("gaziva.whisper")
        root_logger.addHandler(handler)
        app_logger.addHandler(handler)

        try:
            inv = self._create_invite_as(token=secret_token, body={"max_uses": 2})

            # Ошибка Synapse при регистрации с чувствительными строками внутри исключения
            err_msg = (
                f"synapse failure token={secret_token} password={secret_password} "
                f"secret={self.shared_secret} mac={expected_mac}"
            )
            mock_fail = _make_router_async_client(
                get_handler=lambda url, h: _json_response(200, {"nonce": nonce_value}),
                post_handler=mock.MagicMock(side_effect=httpx.ConnectError(err_msg)),
            )
            with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_fail):
                resp_fail = self.client.post(
                    "/api/register",
                    headers={"X-Forwarded-For": "203.0.113.90"},
                    json={
                        "invite_code": inv["code"],
                        "username": "leaktest",
                        "password": secret_password,
                    },
                )
            self.assertEqual(resp_fail.status_code, 503)

            # Успешная регистрация
            mock_ok = _make_router_async_client(
                get_handler=lambda url, h: _json_response(200, {"nonce": nonce_value}),
                post_handler=lambda url, h, p: _json_response(200, {"user_id": f"@leaktest:{self.domain}"}),
            )
            with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_ok):
                resp_ok = self.client.post(
                    "/api/register",
                    headers={"X-Forwarded-For": "203.0.113.91"},
                    json={
                        "invite_code": inv["code"],
                        "username": "leaktest",
                        "password": secret_password,
                    },
                )
            self.assertEqual(resp_ok.status_code, 200)
        finally:
            root_logger.removeHandler(handler)
            app_logger.removeHandler(handler)

        combined_logs = "\n".join(handler.messages)
        for sensitive in (secret_token, secret_password, self.shared_secret, expected_mac):
            self.assertNotIn(sensitive, combined_logs)
            self.assertNotIn(sensitive, str(resp_fail.json()))
            self.assertNotIn(sensitive, str(resp_ok.json()))

    def test_16_push_test_requires_valid_token_and_active_pusher(self) -> None:
        # 1) Без заголовка Authorization -> 401
        r_no_auth = self.client.post("/api/push-test", json={"action": "start"})
        self.assertEqual(r_no_auth.status_code, 401)

        # 2) Невалидный токен (Synapse whoami 401) -> 401
        mock_401 = _make_router_async_client(
            get_handler=lambda url, h: _json_response(401, {"errcode": "M_UNKNOWN_TOKEN"}),
        )
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_401):
            r_bad_tok = self.client.post(
                "/api/push-test",
                headers={"Authorization": "Bearer invalid_tok"},
                json={"action": "start"},
            )
        self.assertEqual(r_bad_tok.status_code, 401)

        # 3) У пользователя 0 Web Push подписок в Synapse -> 400 с понятной ошибкой
        def get_zero_pushers(url: str, headers: dict[str, str]) -> Any:
            if url.endswith("/account/whoami"):
                return _json_response(200, {"user_id": "@stefan:chat.gaziva.test"})
            if url.endswith("/pushers"):
                return _json_response(
                    200,
                    {
                        "pushers": [
                            {"kind": "email", "app_id": "m.email", "pushkey": "a@b.c", "data": {}}
                        ]
                    },
                )
            raise AssertionError(f"Unexpected GET {url}")

        mock_empty = _make_router_async_client(get_handler=get_zero_pushers)
        with mock.patch.object(whisper_app.httpx, "AsyncClient", mock_empty):
            r_zero = self.client.post(
                "/api/push-test",
                headers={"Authorization": "Bearer valid_tok"},
                json={"action": "start"},
            )
        self.assertEqual(r_zero.status_code, 400)
        self.assertEqual(
            r_zero.json()["detail"],
            "На сервере нет активной Web Push подписки для этого аккаунта",
        )

    def test_17_push_test_start_delivers_ring_then_ring_end_to_sygnal(self) -> None:
        sygnal_posts: list[tuple[str, dict[str, Any]]] = []
        slept_durations: list[float] = []
        sequence_done = threading.Event()

        def handle_get(url: str, headers: dict[str, str]) -> Any:
            self.assertEqual(headers.get("Authorization"), "Bearer tok_stefan")
            if url == "http://synapse:8008/_matrix/client/v3/account/whoami":
                return _json_response(200, {"user_id": "@stefan:chat.gaziva.test"})
            if url == "http://synapse:8008/_matrix/client/v3/pushers":
                return _json_response(
                    200,
                    {
                        "pushers": [
                            {
                                "kind": "http",
                                "app_id": "ru.gaziva.web",
                                "pushkey": "p256dh_android_key",
                                "data": {
                                    "url": "http://sygnal:5000/_matrix/push/v1/notify",
                                    "format": "event_id_only",
                                    "endpoint": "https://fcm.googleapis.com/fcm/send/secret_ep",
                                    "auth": "secret_auth_bytes",
                                },
                            }
                        ]
                    },
                )
            raise AssertionError(f"Unexpected GET {url}")

        def handle_post(url: str, headers: dict[str, str], payload: dict[str, Any]) -> Any:
            sygnal_posts.append((url, payload))
            if len(sygnal_posts) >= 2:
                sequence_done.set()
            return _json_response(200, {"rejected": []})

        async def fast_sleep(seconds: float) -> None:
            slept_durations.append(seconds)
            await asyncio.sleep(0)

        router = _make_router_async_client(get_handler=handle_get, post_handler=handle_post)
        with (
            mock.patch.object(whisper_app.httpx, "AsyncClient", router),
            mock.patch.object(whisper_app, "_push_test_sleep", side_effect=fast_sleep),
        ):
            resp = self.client.post(
                "/api/push-test",
                headers={"Authorization": "Bearer tok_stefan"},
                json={
                    "action": "start",
                    "room_id": "!saved_stefan:chat.gaziva.test",
                    "delay_sec": 0,
                    "duration_sec": 12,
                },
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(
                resp.json(),
                {
                    "ok": True,
                    "devices": 1,
                    "delay_sec": 0.0,
                    "duration_sec": 12.0,
                },
            )
            self.assertTrue(sequence_done.wait(timeout=3.0))
            # Give the task's finally block a tick to remove itself from _active_push_tests
            time.sleep(0.02)

        self.assertEqual(slept_durations, [0.0, 12.0])
        self.assertEqual(len(sygnal_posts), 2)

        ring_url, ring_body = sygnal_posts[0]
        self.assertEqual(ring_url, "http://sygnal:5000/_matrix/push/v1/notify")
        ring_notif = ring_body["notification"]
        self.assertEqual(ring_notif["prio"], "high")
        self.assertEqual(ring_notif["room_id"], "!saved_stefan:chat.gaziva.test")
        self.assertEqual(ring_notif["type"], "ru.gaziva.call.ring")
        self.assertTrue(str(ring_notif["event_id"]).startswith("$pushtest_"))
        self.assertEqual(len(ring_notif["devices"]), 1)
        ring_dev = ring_notif["devices"][0]
        self.assertEqual(ring_dev["app_id"], "ru.gaziva.web")
        self.assertEqual(ring_dev["pushkey"], "p256dh_android_key")
        self.assertEqual(ring_dev["tweaks"], {"sound": "ring"})
        self.assertNotIn("url", ring_dev["data"])
        self.assertEqual(ring_dev["data"]["format"], "event_id_only")

        end_url, end_body = sygnal_posts[1]
        self.assertEqual(end_url, "http://sygnal:5000/_matrix/push/v1/notify")
        end_notif = end_body["notification"]
        self.assertEqual(end_notif["prio"], "high")
        self.assertEqual(end_notif["room_id"], "!saved_stefan:chat.gaziva.test")
        self.assertEqual(end_notif["type"], "ru.gaziva.call.ring_end")
        self.assertEqual(end_notif["devices"][0]["tweaks"], {"sound": "ring_end"})
        self.assertEqual(whisper_app._active_push_tests, {})

    def test_18_push_test_stop_cancels_running_task_and_sends_immediate_ring_end(self) -> None:
        sygnal_posts: list[tuple[str, dict[str, Any]]] = []
        entered_delay_sleep = threading.Event()

        def handle_get(url: str, headers: dict[str, str]) -> Any:
            if url.endswith("/account/whoami"):
                return _json_response(200, {"user_id": "@alice:chat.gaziva.test"})
            if url.endswith("/pushers"):
                return _json_response(
                    200,
                    {
                        "pushers": [
                            {
                                "kind": "http",
                                "app_id": "ru.gaziva.web",
                                "pushkey": "p256dh_alice",
                                "data": {
                                    "endpoint": "https://fcm.googleapis.com/fcm/send/alice_ep",
                                    "auth": "alice_auth",
                                },
                            }
                        ]
                    },
                )
            raise AssertionError(f"Unexpected GET {url}")

        def handle_post(url: str, headers: dict[str, str], payload: dict[str, Any]) -> Any:
            sygnal_posts.append((url, payload))
            return _json_response(200, {"rejected": []})

        async def blocking_sleep(seconds: float) -> None:
            entered_delay_sleep.set()
            await asyncio.sleep(30.0)

        router = _make_router_async_client(get_handler=handle_get, post_handler=handle_post)
        with (
            mock.patch.object(whisper_app.httpx, "AsyncClient", router),
            mock.patch.object(whisper_app, "_push_test_sleep", side_effect=blocking_sleep),
        ):
            r_start = self.client.post(
                "/api/push-test",
                headers={"Authorization": "Bearer tok_alice"},
                json={
                    "action": "start",
                    "room_id": "!alice_saved:chat.gaziva.test",
                    "delay_sec": 99,  # Clamped to 15.0
                    "duration_sec": 1,  # Clamped to 6.0
                },
            )
            self.assertEqual(r_start.status_code, 200)
            self.assertEqual(r_start.json()["delay_sec"], 15.0)
            self.assertEqual(r_start.json()["duration_sec"], 6.0)
            self.assertTrue(entered_delay_sleep.wait(timeout=2.0))
            self.assertEqual(len(sygnal_posts), 0)

            # Now stop without repeating room_id: must cancel task & send ring_end for remembered room
            r_stop = self.client.post(
                "/api/push-test",
                headers={"Authorization": "Bearer tok_alice"},
                json={"action": "stop"},
            )
            self.assertEqual(r_stop.status_code, 200)
            self.assertEqual(r_stop.json(), {"ok": True})

        self.assertEqual(whisper_app._active_push_tests, {})
        self.assertEqual(len(sygnal_posts), 1)
        stop_notif = sygnal_posts[0][1]["notification"]
        self.assertEqual(stop_notif["room_id"], "!alice_saved:chat.gaziva.test")
        self.assertEqual(stop_notif["type"], "ru.gaziva.call.ring_end")
        self.assertEqual(stop_notif["devices"][0]["tweaks"], {"sound": "ring_end"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
