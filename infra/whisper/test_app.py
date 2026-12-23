from __future__ import annotations

import asyncio
import importlib.util
import io
import logging
import os
import sys
import tempfile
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

        class Request:
            def __init__(
                self,
                headers: Optional[dict[str, str]] = None,
                form_data: Optional[dict[str, Any]] = None,
            ) -> None:
                self.headers = {k.lower(): v for k, v in (headers or {}).items()}
                self._form_data = form_data or {}
                self.form_called = False

            async def form(self) -> dict[str, Any]:
                self.form_called = True
                return self._form_data

        def Header(default: Any = None) -> Any:  # noqa: N802
            return default

        def Query(default: Any = None) -> Any:  # noqa: N802
            return default

        fastapi_mod.FastAPI = FastAPI  # type: ignore[attr-defined]
        fastapi_mod.HTTPException = HTTPException  # type: ignore[attr-defined]
        fastapi_mod.Header = Header  # type: ignore[attr-defined]
        fastapi_mod.Query = Query  # type: ignore[attr-defined]
        fastapi_mod.Request = Request  # type: ignore[attr-defined]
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

    def get(self, path: str) -> _SimpleResponse:
        if path == "/health":
            data = asyncio.run(whisper_app.health())
            return _SimpleResponse(200, data)
        return _SimpleResponse(404, {"detail": "Not Found"})

    def post(
        self,
        path: str,
        headers: Optional[dict[str, str]] = None,
        files: Optional[dict[str, tuple[str, bytes, str]]] = None,
        data: Optional[dict[str, str]] = None,
        params: Optional[dict[str, str]] = None,
    ) -> _SimpleResponse:
        hdrs = headers or {}
        auth = None
        for k, v in hdrs.items():
            if k.lower() == "authorization":
                auth = v
                break

        form_dict: dict[str, Any] = dict(data or {})
        if files and "file" in files:
            fname, content, ctype = files["file"]
            form_dict["file"] = _FakeUploadFile(content, filename=fname, content_type=ctype)

        from fastapi import Request  # type: ignore[attr-defined]

        req = Request(headers=hdrs, form_data=form_dict)
        self.last_request = req
        language = (params or {}).get("language")
        try:
            payload = asyncio.run(
                whisper_app.transcribe(request=req, authorization=auth, language=language)
            )
            return _SimpleResponse(200, payload)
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


class WhisperServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir_obj = tempfile.TemporaryDirectory(prefix="gaziva_whisper_test_")
        self.tmp_dir = self._tmp_dir_obj.name
        self._env_patch = mock.patch.dict(
            os.environ,
            {
                "WHISPER_TEMP_DIR": self.tmp_dir,
                "MAX_AUDIO_BYTES": str(1024 * 1024),
                "SYNAPSE_INTERNAL_URL": "http://synapse:8008",
                "SYNAPSE_TIMEOUT_SEC": "2.0",
            },
            clear=False,
        )
        self._env_patch.start()
        if HAS_REAL_DEPS:
            from fastapi.testclient import TestClient

            self.client: Any = TestClient(whisper_app.app)
        else:
            self.client = _LocalAdapterClient()

    def tearDown(self) -> None:
        self._env_patch.stop()
        self._tmp_dir_obj.cleanup()

    def _remaining_tmp_files(self) -> list[str]:
        return os.listdir(self.tmp_dir)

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


if __name__ == "__main__":
    unittest.main(verbosity=2)
