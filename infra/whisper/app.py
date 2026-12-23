from __future__ import annotations

import asyncio
import logging
import os
import re
import tempfile
import threading
from typing import Any, Optional

import httpx
from fastapi import FastAPI, Header, HTTPException, Query, Request

logger = logging.getLogger("gaziva.whisper")
if not logger.handlers:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

CHUNK_SIZE = 64 * 1024  # 64 KiB
MULTIPART_OVERHEAD_BYTES = 1024 * 1024  # 1 MiB запас под заголовки multipart при ранней проверке Content-Length
ALLOWED_EXTENSIONS = frozenset({
    ".ogg",
    ".oga",
    ".opus",
    ".webm",
    ".mp4",
    ".m4a",
    ".wav",
    ".mp3",
    ".flac",
    ".aac",
})
LANG_RE = re.compile(r"^[a-zA-Z]{2,5}$")

_model_lock = threading.Lock()
_model_instance: Any = None
_inference_semaphores: dict[int, asyncio.Semaphore] = {}
_semaphore_lock = threading.Lock()


def get_synapse_internal_url() -> str:
    return os.environ.get("SYNAPSE_INTERNAL_URL", "http://synapse:8008").rstrip("/")


def get_whisper_model_name() -> str:
    return os.environ.get("WHISPER_MODEL", "base")


def get_whisper_compute_type() -> str:
    return os.environ.get("WHISPER_COMPUTE_TYPE", "int8")


def get_whisper_cpu_threads() -> int:
    try:
        value = int(os.environ.get("WHISPER_CPU_THREADS", "2"))
        return max(1, value)
    except ValueError:
        return 2


def get_max_audio_bytes() -> int:
    try:
        value = int(os.environ.get("MAX_AUDIO_BYTES", str(20 * 1024 * 1024)))
        return max(1, value)
    except ValueError:
        return 20 * 1024 * 1024


def get_synapse_timeout_sec() -> float:
    try:
        value = float(os.environ.get("SYNAPSE_TIMEOUT_SEC", "5.0"))
        return max(0.5, value)
    except ValueError:
        return 5.0


def get_temp_dir() -> str:
    return os.environ.get("WHISPER_TEMP_DIR") or tempfile.gettempdir()


def _get_inference_semaphore() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    loop_id = id(loop)
    with _semaphore_lock:
        sem = _inference_semaphores.get(loop_id)
        if sem is None:
            sem = asyncio.Semaphore(1)
            _inference_semaphores[loop_id] = sem
        return sem


def _extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    if not token or any(ch.isspace() for ch in token):
        return None
    return token


def _safe_audio_extension(filename: Optional[str], content_type: Optional[str]) -> str:
    if filename:
        _, ext = os.path.splitext(filename)
        ext_lower = ext.lower()
        if ext_lower in ALLOWED_EXTENSIONS:
            return ext_lower
    if content_type:
        ct = content_type.split(";", 1)[0].strip().lower()
        ct_map = {
            "audio/ogg": ".ogg",
            "audio/opus": ".opus",
            "audio/webm": ".webm",
            "audio/mp4": ".m4a",
            "audio/x-m4a": ".m4a",
            "audio/mpeg": ".mp3",
            "audio/wav": ".wav",
            "audio/x-wav": ".wav",
            "audio/flac": ".flac",
            "audio/aac": ".aac",
        }
        if ct in ct_map:
            return ct_map[ct]
    return ".bin"


def _sanitize_language(language: Optional[str]) -> Optional[str]:
    if not language:
        return None
    lang = language.strip().lower()
    if lang in ("auto", ""):
        return None
    if LANG_RE.match(lang):
        return lang
    return None


def get_model() -> Any:
    global _model_instance
    if _model_instance is not None:
        return _model_instance
    with _model_lock:
        if _model_instance is None:
            from faster_whisper import WhisperModel

            _model_instance = WhisperModel(
                get_whisper_model_name(),
                device="cpu",
                compute_type=get_whisper_compute_type(),
                cpu_threads=get_whisper_cpu_threads(),
            )
    return _model_instance


async def verify_synapse_token(token: str) -> None:
    whoami_url = f"{get_synapse_internal_url()}/_matrix/client/v3/account/whoami"
    timeout = get_synapse_timeout_sec()
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(
                whoami_url,
                headers={"Authorization": f"Bearer {token}"},
            )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        logger.warning("Synapse token verification unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Authentication service unavailable") from None

    if response.status_code != 200:
        raise HTTPException(status_code=401, detail="Unauthorized")


def _transcribe_file_sync(file_path: str, language: Optional[str]) -> tuple[str, str]:
    model = get_model()
    kwargs: dict[str, Any] = {"vad_filter": True}
    if language:
        kwargs["language"] = language
    segments, info = model.transcribe(file_path, **kwargs)
    text_parts = [seg.text.strip() for seg in segments if getattr(seg, "text", None) and seg.text.strip()]
    text = " ".join(text_parts).strip()
    detected_language = getattr(info, "language", None) or language or ""
    return text, str(detected_language)


def _unlink_silent(path: Optional[str]) -> None:
    if not path:
        return
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


app = FastAPI(title="Gaziva Whisper STT", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/transcribe")
async def transcribe(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    language: Optional[str] = Query(default=None),
) -> dict[str, str]:
    # 1. Проверка Authorization: Bearer <token> ДО чтения тела запроса
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    # 2. Валидация токена через внутренний Synapse whoami (никогда не fail-open)
    await verify_synapse_token(token)

    # Ранняя защита от заведомо огромного Content-Length до чтения тела
    max_bytes = get_max_audio_bytes()
    content_length_hdr = request.headers.get("content-length")
    if content_length_hdr:
        try:
            if int(content_length_hdr) > max_bytes + MULTIPART_OVERHEAD_BYTES:
                raise HTTPException(status_code=413, detail="Payload Too Large")
        except ValueError:
            pass

    # 3. Разбор multipart-формы и потоковое чтение чанками по 64 KiB во временный файл
    form: Any = None
    upload: Any = None
    tmp_path: Optional[str] = None
    try:
        try:
            form = await request.form()
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid multipart request") from None

        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(status_code=400, detail="Missing audio file")

        form_language = form.get("language") if isinstance(form.get("language"), str) else None
        effective_language = _sanitize_language(language or form_language)

        safe_ext = _safe_audio_extension(
            getattr(upload, "filename", None),
            getattr(upload, "content_type", None),
        )

        with tempfile.NamedTemporaryFile(
            mode="wb",
            dir=get_temp_dir(),
            prefix="stt_",
            suffix=safe_ext,
            delete=False,
        ) as tmp_file:
            tmp_path = tmp_file.name
            total_bytes = 0
            while True:
                chunk = await upload.read(CHUNK_SIZE)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > max_bytes:
                    raise HTTPException(status_code=413, detail="Payload Too Large")
                tmp_file.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="Empty audio file")

        # 4. CPU-инференс в отдельном потоке под asyncio.Semaphore(1)
        semaphore = _get_inference_semaphore()
        async with semaphore:
            try:
                text, detected_language = await asyncio.to_thread(
                    _transcribe_file_sync,
                    tmp_path,
                    effective_language,
                )
            except HTTPException:
                raise
            except Exception as exc:
                # Никакого логирования токена, текста, имени файла или stack trace
                logger.error("Transcription failed: %s", type(exc).__name__)
                raise HTTPException(status_code=500, detail="Transcription failed") from None

        return {"text": text, "language": detected_language}
    finally:
        # 5. Безусловное удаление временного файла и закрытие multipart-ресурсов
        _unlink_silent(tmp_path)
        close_fn = getattr(upload, "close", None)
        if callable(close_fn):
            try:
                res = close_fn()
                if asyncio.iscoroutine(res):
                    await res
            except Exception:
                pass
        form_close_fn = getattr(form, "close", None)
        if callable(form_close_fn):
            try:
                res = form_close_fn()
                if asyncio.iscoroutine(res):
                    await res
            except Exception:
                pass
