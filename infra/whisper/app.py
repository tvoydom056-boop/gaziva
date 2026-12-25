from __future__ import annotations

import asyncio
from collections import deque
import contextlib
import hashlib
import hmac
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import tempfile
import threading
import time
import unicodedata
from pathlib import Path
import sys
from typing import Any, Optional
from urllib.parse import quote

import httpx
from fastapi import FastAPI, Header, HTTPException, Query, Request, WebSocket

_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

import meet  # noqa: E402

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
USERNAME_RE = re.compile(r"^[a-z0-9._-]{2,32}$")
INVITE_CODE_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")

MAX_INVITE_USES = 10
MAX_INVITE_EXPIRES_DAYS = 30
MAX_DISPLAY_NAME_LEN = 64
MIN_PASSWORD_LEN = 8
MAX_PASSWORD_LEN = 256
RATE_LIMIT_WINDOW_SEC = 60.0

_model_lock = threading.Lock()
_model_instance: Any = None
_inference_semaphores: dict[int, asyncio.Semaphore] = {}
_semaphore_lock = threading.Lock()


class SlidingWindowRateLimiter:
    """Потокобезопасный in-memory sliding-window ограничитель запросов по IP."""

    def __init__(self, window_sec: float = RATE_LIMIT_WINDOW_SEC) -> None:
        self._window_sec = window_sec
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = {}

    def allow(self, key: str, limit: int) -> bool:
        now = time.monotonic()
        cutoff = now - self._window_sec
        with self._lock:
            bucket = self._hits.get(key)
            if bucket is None:
                bucket = deque()
                self._hits[key] = bucket

            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= limit:
                return False

            bucket.append(now)

            # Периодическая очистка устаревших ключей, чтобы память не росла неограниченно
            if len(self._hits) > 4096:
                stale_keys = [
                    k for k, dq in self._hits.items()
                    if not dq or dq[-1] <= cutoff
                ]
                for stale_key in stale_keys:
                    self._hits.pop(stale_key, None)

            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


_register_rate_limiter = SlidingWindowRateLimiter()
_preview_rate_limiter = SlidingWindowRateLimiter()
_push_test_rate_limiter = SlidingWindowRateLimiter()
_meet_preview_rate_limiter = SlidingWindowRateLimiter()
_meet_join_rate_limiter = SlidingWindowRateLimiter()
_meet_ice_rate_limiter = SlidingWindowRateLimiter()

_active_push_tests: dict[str, asyncio.Task[Any]] = {}
_active_push_test_rooms: dict[str, str] = {}


def reset_rate_limiters() -> None:
    _register_rate_limiter.reset()
    _preview_rate_limiter.reset()
    _push_test_rate_limiter.reset()
    _meet_preview_rate_limiter.reset()
    _meet_join_rate_limiter.reset()
    _meet_ice_rate_limiter.reset()


def get_synapse_internal_url() -> str:
    return os.environ.get("SYNAPSE_INTERNAL_URL", "http://synapse:8008").rstrip("/")


def get_sygnal_internal_url() -> str:
    return os.environ.get("SYGNAL_INTERNAL_URL", "http://sygnal:5000").rstrip("/")


def get_push_test_rate_limit_per_min() -> int:
    try:
        value = int(os.environ.get("PUSH_TEST_RATE_LIMIT_PER_MIN", "10"))
        return max(1, value)
    except ValueError:
        return 10


def get_synapse_registration_shared_secret() -> str:
    return os.environ.get("SYNAPSE_REGISTRATION_SHARED_SECRET", "")


def get_domain() -> str:
    domain = os.environ.get("DOMAIN", "localhost").strip()
    return domain or "localhost"


def get_invites_db_path() -> str:
    path = os.environ.get("INVITES_DB_PATH", "/data/invites.db").strip()
    return path or "/data/invites.db"


def get_register_rate_limit_per_min() -> int:
    try:
        value = int(os.environ.get("REGISTER_RATE_LIMIT_PER_MIN", "5"))
        return max(1, value)
    except ValueError:
        return 5


def get_preview_rate_limit_per_min() -> int:
    try:
        value = int(os.environ.get("PREVIEW_RATE_LIMIT_PER_MIN", "20"))
        return max(1, value)
    except ValueError:
        return 20


def get_meet_preview_rate_limit_per_min() -> int:
    try:
        value = int(os.environ.get("MEET_PREVIEW_RATE_LIMIT_PER_MIN", "30"))
        return max(1, value)
    except ValueError:
        return 30


def get_meet_join_rate_limit_per_min() -> int:
    try:
        value = int(os.environ.get("MEET_JOIN_RATE_LIMIT_PER_MIN", "15"))
        return max(1, value)
    except ValueError:
        return 15


def get_meet_ice_rate_limit_per_min() -> int:
    try:
        value = int(os.environ.get("MEET_ICE_RATE_LIMIT_PER_MIN", "20"))
        return max(1, value)
    except ValueError:
        return 20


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


def _extract_client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for")
    if xff:
        first_ip = xff.split(",", 1)[0].strip()
        if first_ip:
            return first_ip
    client = getattr(request, "client", None)
    host = getattr(client, "host", None)
    if host:
        return str(host)
    return "unknown"


def _localpart_from_user_id(user_id: str) -> str:
    cleaned = user_id.strip()
    if cleaned.startswith("@"):
        cleaned = cleaned[1:]
    if ":" in cleaned:
        cleaned = cleaned.split(":", 1)[0]
    return cleaned or "user"


def _sanitize_display_name(raw_name: str) -> str:
    cleaned = "".join(ch for ch in raw_name if not unicodedata.category(ch).startswith("C"))
    return cleaned.strip()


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


def _open_invites_db(db_path: str) -> sqlite3.Connection:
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
        CREATE TABLE IF NOT EXISTS invites (
            code TEXT PRIMARY KEY,
            created_by TEXT NOT NULL,
            created_by_name TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            max_uses INTEGER NOT NULL,
            uses_count INTEGER NOT NULL DEFAULT 0,
            revoked INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    return conn


def _format_invite_row(row: dict[str, Any], domain: str) -> dict[str, Any]:
    code = str(row["code"])
    return {
        "code": code,
        "url": f"https://{domain}/?invite={code}",
        "created_by": str(row["created_by"]),
        "created_by_name": str(row["created_by_name"]),
        "created_at": int(row["created_at"]),
        "expires_at": int(row["expires_at"]),
        "max_uses": int(row["max_uses"]),
        "uses_count": int(row["uses_count"]),
        "revoked": bool(row["revoked"]),
    }


def _db_create_invite(
    db_path: str,
    *,
    code: str,
    created_by: str,
    created_by_name: str,
    created_at: int,
    expires_at: int,
    max_uses: int,
) -> dict[str, Any]:
    conn = _open_invites_db(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            """
            INSERT INTO invites (
                code, created_by, created_by_name, created_at, expires_at, max_uses, uses_count, revoked
            ) VALUES (?, ?, ?, ?, ?, ?, 0, 0)
            """,
            (code, created_by, created_by_name, created_at, expires_at, max_uses),
        )
        conn.execute("COMMIT")
        return {
            "code": code,
            "created_by": created_by,
            "created_by_name": created_by_name,
            "created_at": created_at,
            "expires_at": expires_at,
            "max_uses": max_uses,
            "uses_count": 0,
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


def _db_list_invites(db_path: str, created_by: str) -> list[dict[str, Any]]:
    conn = _open_invites_db(db_path)
    try:
        rows = conn.execute(
            """
            SELECT code, created_by, created_by_name, created_at, expires_at, max_uses, uses_count, revoked
            FROM invites
            WHERE created_by = ?
            ORDER BY created_at DESC
            """,
            (created_by,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def _db_revoke_invite(db_path: str, code: str, user_id: str) -> str:
    conn = _open_invites_db(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT created_by FROM invites WHERE code = ?",
            (code,),
        ).fetchone()
        if row is None:
            conn.execute("ROLLBACK")
            return "not_found"
        if str(row["created_by"]) != user_id:
            conn.execute("ROLLBACK")
            return "forbidden"
        conn.execute("UPDATE invites SET revoked = 1 WHERE code = ?", (code,))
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


def _db_get_invite(db_path: str, code: str) -> Optional[dict[str, Any]]:
    conn = _open_invites_db(db_path)
    try:
        row = conn.execute(
            """
            SELECT code, created_by, created_by_name, created_at, expires_at, max_uses, uses_count, revoked
            FROM invites
            WHERE code = ?
            """,
            (code,),
        ).fetchone()
        return dict(row) if row is not None else None
    finally:
        conn.close()


def _db_reserve_invite_slot(db_path: str, code: str, now: int) -> tuple[Optional[dict[str, Any]], str]:
    conn = _open_invites_db(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """
            SELECT code, created_by, created_by_name, created_at, expires_at, max_uses, uses_count, revoked
            FROM invites
            WHERE code = ?
            """,
            (code,),
        ).fetchone()
        if row is None:
            conn.execute("ROLLBACK")
            return None, "not_found"
        if (
            int(row["revoked"]) != 0
            or int(row["expires_at"]) <= now
            or int(row["uses_count"]) >= int(row["max_uses"])
        ):
            conn.execute("ROLLBACK")
            return None, "gone"
        conn.execute(
            "UPDATE invites SET uses_count = uses_count + 1 WHERE code = ?",
            (code,),
        )
        conn.execute("COMMIT")
        return dict(row), "ok"
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        conn.close()


def _db_release_invite_slot(db_path: str, code: str) -> None:
    conn = _open_invites_db(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE invites SET uses_count = MAX(0, uses_count - 1) WHERE code = ?",
            (code,),
        )
        conn.execute("COMMIT")
    except Exception:
        try:
            conn.execute("ROLLBACK")
        except Exception:
            pass
        raise
    finally:
        conn.close()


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


async def authenticate_synapse_user(token: str, *, fetch_display_name: bool = False) -> tuple[str, str]:
    base_url = get_synapse_internal_url()
    whoami_url = f"{base_url}/_matrix/client/v3/account/whoami"
    timeout = get_synapse_timeout_sec()
    headers = {"Authorization": f"Bearer {token}"}

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(whoami_url, headers=headers)
            if response.status_code != 200:
                raise HTTPException(status_code=401, detail="Unauthorized")

            try:
                whoami_data = response.json()
            except Exception:
                raise HTTPException(status_code=401, detail="Unauthorized") from None

            user_id = whoami_data.get("user_id") if isinstance(whoami_data, dict) else None
            if not isinstance(user_id, str) or not user_id.strip():
                raise HTTPException(status_code=401, detail="Unauthorized")

            user_id = user_id.strip()
            display_name = _localpart_from_user_id(user_id)

            if fetch_display_name:
                profile_url = f"{base_url}/_matrix/client/v3/profile/{quote(user_id, safe='')}/displayname"
                try:
                    profile_resp = await client.get(profile_url, headers=headers)
                    if profile_resp.status_code == 200:
                        profile_data = profile_resp.json()
                        raw_display = (
                            profile_data.get("displayname")
                            if isinstance(profile_data, dict)
                            else None
                        )
                        if isinstance(raw_display, str):
                            sanitized = _sanitize_display_name(raw_display)[:MAX_DISPLAY_NAME_LEN]
                            if sanitized:
                                display_name = sanitized
                except Exception:
                    # Фолбек на localpart при недоступности профиля
                    pass

            return user_id, display_name
    except HTTPException:
        raise
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        logger.warning("Synapse token verification unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Authentication service unavailable") from None


def _compute_registration_mac(secret: str, nonce: str, username: str, password: str) -> str:
    mac_payload = f"{nonce}\0{username}\0{password}\0notadmin".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), mac_payload, hashlib.sha1).hexdigest()


async def _read_json_object(request: Request, *, allow_empty: bool = False) -> dict[str, Any]:
    if allow_empty:
        body_fn = getattr(request, "body", None)
        if callable(body_fn):
            try:
                raw = await body_fn()
            except Exception:
                raise HTTPException(status_code=400, detail="Invalid JSON body") from None
            if not raw or not raw.strip():
                return {}
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except Exception:
                raise HTTPException(status_code=400, detail="Invalid JSON body") from None
            if not isinstance(parsed, dict):
                raise HTTPException(status_code=400, detail="JSON object expected")
            return parsed

    try:
        parsed = await request.json()
    except Exception:
        if allow_empty:
            return {}
        raise HTTPException(status_code=400, detail="Invalid JSON body") from None

    if parsed is None and allow_empty:
        return {}
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="JSON object expected")
    return parsed


def _parse_bounded_int(value: Any, *, default: int, min_val: int, max_val: int, field_name: str) -> int:
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise HTTPException(status_code=400, detail=f"Invalid {field_name}")
    if value < min_val or value > max_val:
        raise HTTPException(status_code=400, detail=f"{field_name} out of range")
    return value


def _parse_clamped_float(
    value: Any,
    *,
    default: float,
    min_val: float,
    max_val: float,
    field_name: str,
) -> float:
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise HTTPException(status_code=400, detail=f"Invalid {field_name}")
    fval = float(value)
    if not math.isfinite(fval):
        raise HTTPException(status_code=400, detail=f"Invalid {field_name}")
    return max(min_val, min(max_val, fval))


async def _push_test_sleep(seconds: float) -> None:
    if seconds > 0:
        await asyncio.sleep(seconds)
    else:
        await asyncio.sleep(0)


async def _fetch_user_webpush_devices(token: str) -> list[dict[str, Any]]:
    pushers_url = f"{get_synapse_internal_url()}/_matrix/client/v3/pushers"
    timeout = get_synapse_timeout_sec()
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(
                pushers_url,
                headers={"Authorization": f"Bearer {token}"},
            )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        logger.warning("Synapse pushers lookup unavailable: %s", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Push service unavailable") from None

    if resp.status_code == 401:
        raise HTTPException(status_code=401, detail="Unauthorized")
    if resp.status_code != 200:
        logger.error("Synapse pushers lookup failed: status=%s", resp.status_code)
        raise HTTPException(status_code=502, detail="Failed to query push subscriptions")

    try:
        body = resp.json()
    except Exception:
        raise HTTPException(status_code=502, detail="Failed to parse push subscriptions") from None

    raw_pushers = body.get("pushers") if isinstance(body, dict) else None
    if not isinstance(raw_pushers, list):
        return []

    devices: list[dict[str, Any]] = []
    now_ts = int(time.time())
    for item in raw_pushers:
        if not isinstance(item, dict):
            continue
        if item.get("kind") != "http":
            continue
        pushkey = item.get("pushkey")
        if not isinstance(pushkey, str) or not pushkey.strip():
            continue
        app_id_raw = item.get("app_id")
        app_id = app_id_raw.strip() if isinstance(app_id_raw, str) and app_id_raw.strip() else "ru.gaziva.web"
        pdata = item.get("data")
        if not isinstance(pdata, dict):
            continue

        has_webpush_keys = (
            isinstance(pdata.get("endpoint"), str)
            and bool(pdata["endpoint"].strip())
            and isinstance(pdata.get("auth"), str)
            and bool(pdata["auth"].strip())
        )
        if not (has_webpush_keys or app_id == "ru.gaziva.web"):
            continue

        clean_data = {k: v for k, v in pdata.items() if k != "url"}
        devices.append(
            {
                "app_id": app_id,
                "pushkey": pushkey.strip(),
                "pushkey_ts": now_ts,
                "data": clean_data,
            }
        )
    return devices


async def _post_sygnal_push_notification(
    *,
    sygnal_url: str,
    base_devices: list[dict[str, Any]],
    room_id: str,
    event_id: str,
    event_type: str,
    sound: str,
) -> None:
    notify_url = f"{sygnal_url}/_matrix/push/v1/notify"
    devices_payload = [
        {
            "app_id": d["app_id"],
            "pushkey": d["pushkey"],
            "pushkey_ts": d["pushkey_ts"],
            "data": dict(d["data"]),
            "tweaks": {"sound": sound},
        }
        for d in base_devices
    ]
    payload = {
        "notification": {
            "event_id": event_id,
            "room_id": room_id,
            "type": event_type,
            "prio": "high",
            "counts": {"unread": 0},
            "devices": devices_payload,
        }
    }
    timeout = get_synapse_timeout_sec()
    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(notify_url, json=payload)
        if resp.status_code >= 400:
            logger.warning("Sygnal push-test notify returned status=%s", resp.status_code)


async def _cancel_user_push_test(user_id: str) -> Optional[str]:
    existing = _active_push_tests.pop(user_id, None)
    remembered_room = _active_push_test_rooms.pop(user_id, None)
    if existing is not None and not existing.done():
        existing.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await existing
    return remembered_room


async def cancel_all_push_tests() -> None:
    for uid in list(_active_push_tests.keys()):
        await _cancel_user_push_test(uid)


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


app = FastAPI(title="Gaziva API", docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


class _FastAPIMeetSocket:
    def __init__(self, websocket: WebSocket) -> None:
        self._ws = websocket

    async def accept(self) -> None:
        await self._ws.accept()

    async def receive_text(self) -> str:
        return await self._ws.receive_text()

    async def send_json(self, payload: dict[str, Any]) -> None:
        await self._ws.send_json(payload)

    async def close(self, code: int = 1000, reason: str = "") -> None:
        await self._ws.close(code=code, reason=reason)


@app.post("/api/meet")
async def create_meet_room(
    request: Request,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user_id, display_name = await authenticate_synapse_user(token, fetch_display_name=True)

    payload = await _read_json_object(request, allow_empty=True)
    raw_title = payload.get("title")
    if raw_title is not None and not isinstance(raw_title, str):
        raise HTTPException(status_code=400, detail="Invalid title")
    title = meet.sanitize_meet_title(raw_title, display_name)

    raw_expires_days = payload.get("expires_days")
    now = int(time.time())
    if raw_expires_days is None or (not isinstance(raw_expires_days, bool) and raw_expires_days == 0):
        expires_at = 0
    else:
        expires_days = _parse_bounded_int(
            raw_expires_days,
            default=0,
            min_val=1,
            max_val=meet.MAX_MEET_EXPIRES_DAYS,
            field_name="expires_days",
        )
        expires_at = now + expires_days * 86400

    code = meet.generate_meet_code()
    row = await asyncio.to_thread(
        meet.db_create_meet_room,
        get_invites_db_path(),
        code=code,
        title=title,
        created_by=user_id,
        created_by_name=display_name,
        created_at=now,
        expires_at=expires_at,
    )
    return meet.format_meet_room_row(
        row,
        get_domain(),
        active_count=0,
        participant_names=[],
        include_creator_id=True,
    )


@app.get("/api/meet")
async def list_meet_rooms(
    authorization: Optional[str] = Header(default=None),
) -> dict[str, list[dict[str, Any]]]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user_id, _ = await authenticate_synapse_user(token, fetch_display_name=False)
    rows = await asyncio.to_thread(meet.db_list_meet_rooms, get_invites_db_path(), user_id)
    domain = get_domain()
    formatted: list[dict[str, Any]] = []
    for row in rows:
        active_count, names = meet.meet_hub.get_room_stats(str(row["code"]))
        formatted.append(
            meet.format_meet_room_row(
                row,
                domain,
                active_count=active_count,
                participant_names=names,
                include_creator_id=True,
            )
        )
    return {"rooms": formatted}


@app.delete("/api/meet/{code}")
async def delete_meet_room(
    code: str,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user_id, _ = await authenticate_synapse_user(token, fetch_display_name=False)

    if not meet.MEET_CODE_RE.fullmatch(code):
        raise HTTPException(status_code=404, detail="Meet room not found")

    result = await asyncio.to_thread(meet.db_revoke_meet_room, get_invites_db_path(), code, user_id)
    if result == "not_found":
        raise HTTPException(status_code=404, detail="Meet room not found")
    if result == "forbidden":
        raise HTTPException(status_code=403, detail="Forbidden")

    await meet.meet_hub.close_room(code, reason="Встреча завершена организатором")
    return {"ok": True, "code": code}


@app.get("/api/meet/{code}")
async def preview_meet_room(code: str, request: Request) -> dict[str, Any]:
    client_ip = _extract_client_ip(request)
    if not _meet_preview_rate_limiter.allow(client_ip, get_meet_preview_rate_limit_per_min()):
        raise HTTPException(status_code=429, detail="Too Many Requests")

    if not meet.MEET_CODE_RE.fullmatch(code):
        raise HTTPException(status_code=404, detail="Meet room not found")

    row = await asyncio.to_thread(meet.db_get_meet_room, get_invites_db_path(), code)
    if row is None:
        raise HTTPException(status_code=404, detail="Meet room not found")
    if not meet.is_meet_room_active(row):
        raise HTTPException(status_code=410, detail="Meet room is expired or closed")

    active_count, _participant_names = meet.meet_hub.get_room_stats(code)
    return {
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


@app.post("/api/meet/{code}/join")
async def join_meet_room(
    code: str,
    request: Request,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    client_ip = _extract_client_ip(request)
    if not _meet_join_rate_limiter.allow(client_ip, get_meet_join_rate_limit_per_min()):
        raise HTTPException(status_code=429, detail="Too Many Requests")

    if not meet.MEET_CODE_RE.fullmatch(code):
        raise HTTPException(status_code=404, detail="Meet room not found")

    row = await asyncio.to_thread(meet.db_get_meet_room, get_invites_db_path(), code)
    if row is None:
        raise HTTPException(status_code=404, detail="Meet room not found")
    if not meet.is_meet_room_active(row):
        raise HTTPException(status_code=410, detail="Meet room is expired or closed")

    payload = await _read_json_object(request, allow_empty=True)
    raw_display_name = payload.get("display_name")
    if raw_display_name is not None and not isinstance(raw_display_name, str):
        raise HTTPException(status_code=400, detail="Invalid display_name")

    raw_reconnect_token = payload.get("reconnect_token")
    if raw_reconnect_token is not None and not isinstance(raw_reconnect_token, str):
        raise HTTPException(status_code=400, detail="Invalid reconnect_token")
    reconnect_token = raw_reconnect_token.strip() if isinstance(raw_reconnect_token, str) and raw_reconnect_token.strip() else None

    is_host = False
    profile_display_name: Optional[str] = None
    bearer = _extract_bearer_token(authorization)
    if bearer:
        try:
            uid, fetched_name = await authenticate_synapse_user(bearer, fetch_display_name=True)
            is_host = uid == str(row["created_by"])
            profile_display_name = fetched_name
        except Exception:
            is_host = False
            profile_display_name = None

    fallback_name = profile_display_name or "Гость"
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
        raise HTTPException(status_code=409, detail="Комната заполнена") from None

    ice_servers, ice_ttl = meet.generate_meet_ice_servers(
        session.participant_id,
        domain=get_domain(),
    )
    return {
        "code": str(row["code"]),
        "title": str(row["title"]),
        "host_name": str(row["created_by_name"]),
        "participant_id": session.participant_id,
        "display_name": session.name,
        "is_host": session.is_host,
        "session_token": session.session_token,
        "ice_servers": ice_servers,
        "ice_ttl": ice_ttl,
    }


@app.post("/api/meet/{code}/ice")
async def refresh_meet_ice(
    code: str,
    request: Request,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    client_ip = _extract_client_ip(request)
    if not _meet_ice_rate_limiter.allow(client_ip, get_meet_ice_rate_limit_per_min()):
        raise HTTPException(status_code=429, detail="Too Many Requests")

    session_token = _extract_bearer_token(authorization)
    if not session_token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    if not meet.MEET_CODE_RE.fullmatch(code):
        raise HTTPException(status_code=404, detail="Meet room not found")

    row = await asyncio.to_thread(meet.db_get_meet_room, get_invites_db_path(), code)
    if row is None:
        raise HTTPException(status_code=404, detail="Meet room not found")
    if not meet.is_meet_room_active(row):
        raise HTTPException(status_code=410, detail="Meet room is expired or closed")

    session = meet.meet_hub.validate_session(code, session_token)
    if session is None:
        raise HTTPException(status_code=401, detail="Unauthorized")

    ice_servers, ice_ttl = meet.generate_meet_ice_servers(
        session.participant_id,
        domain=get_domain(),
    )
    return {"ice_servers": ice_servers, "ice_ttl": ice_ttl}


@app.websocket("/api/meet/{code}/ws")
async def meet_websocket(websocket: WebSocket, code: str) -> None:
    query_params = getattr(websocket, "query_params", {}) or {}
    token = query_params.get("token") if hasattr(query_params, "get") else None
    await meet.meet_hub.serve_socket(
        code,
        token if isinstance(token, str) else None,
        _FastAPIMeetSocket(websocket),
        get_invites_db_path(),
    )


@app.post("/api/invites")
async def create_invite(
    request: Request,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user_id, display_name = await authenticate_synapse_user(token, fetch_display_name=True)

    payload = await _read_json_object(request, allow_empty=True)
    max_uses = _parse_bounded_int(
        payload.get("max_uses"),
        default=1,
        min_val=1,
        max_val=MAX_INVITE_USES,
        field_name="max_uses",
    )
    expires_days = _parse_bounded_int(
        payload.get("expires_days"),
        default=7,
        min_val=1,
        max_val=MAX_INVITE_EXPIRES_DAYS,
        field_name="expires_days",
    )

    code = secrets.token_urlsafe(12)
    now = int(time.time())
    expires_at = now + expires_days * 86400
    db_path = get_invites_db_path()

    row = await asyncio.to_thread(
        _db_create_invite,
        db_path,
        code=code,
        created_by=user_id,
        created_by_name=display_name,
        created_at=now,
        expires_at=expires_at,
        max_uses=max_uses,
    )
    return _format_invite_row(row, get_domain())


@app.get("/api/invites")
async def list_invites(
    authorization: Optional[str] = Header(default=None),
) -> dict[str, list[dict[str, Any]]]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user_id, _ = await authenticate_synapse_user(token, fetch_display_name=False)
    rows = await asyncio.to_thread(_db_list_invites, get_invites_db_path(), user_id)
    domain = get_domain()
    return {"invites": [_format_invite_row(r, domain) for r in rows]}


@app.delete("/api/invites/{code}")
async def delete_invite(
    code: str,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user_id, _ = await authenticate_synapse_user(token, fetch_display_name=False)

    if not INVITE_CODE_RE.fullmatch(code):
        raise HTTPException(status_code=404, detail="Invite not found")

    result = await asyncio.to_thread(_db_revoke_invite, get_invites_db_path(), code, user_id)
    if result == "not_found":
        raise HTTPException(status_code=404, detail="Invite not found")
    if result == "forbidden":
        raise HTTPException(status_code=403, detail="Forbidden")

    return {"ok": True, "code": code}


@app.get("/api/invites/{code}")
@app.get("/api/invites/{code}/preview")
async def preview_invite(code: str, request: Request) -> dict[str, Any]:
    client_ip = _extract_client_ip(request)
    if not _preview_rate_limiter.allow(client_ip, get_preview_rate_limit_per_min()):
        raise HTTPException(status_code=429, detail="Too Many Requests")

    if not INVITE_CODE_RE.fullmatch(code):
        raise HTTPException(status_code=404, detail="Invite not found")

    row = await asyncio.to_thread(_db_get_invite, get_invites_db_path(), code)
    if row is None:
        raise HTTPException(status_code=404, detail="Invite not found")

    now = int(time.time())
    if (
        int(row["revoked"]) != 0
        or int(row["expires_at"]) <= now
        or int(row["uses_count"]) >= int(row["max_uses"])
    ):
        raise HTTPException(status_code=410, detail="Invite is expired or no longer valid")

    return {
        "valid": True,
        "code": str(row["code"]),
        "inviter_name": str(row["created_by_name"]),
        "inviter_id": str(row["created_by"]),
        "server_name": get_domain(),
        "remaining_uses": int(row["max_uses"]) - int(row["uses_count"]),
        "expires_at": int(row["expires_at"]),
    }


@app.post("/api/register")
async def register_with_invite(request: Request) -> dict[str, str]:
    client_ip = _extract_client_ip(request)
    if not _register_rate_limiter.allow(client_ip, get_register_rate_limit_per_min()):
        raise HTTPException(status_code=429, detail="Too Many Requests")

    payload = await _read_json_object(request, allow_empty=False)

    invite_code = payload.get("invite_code")
    username = payload.get("username")
    password = payload.get("password")
    raw_display_name = payload.get("display_name")

    if not isinstance(invite_code, str) or not invite_code.strip():
        raise HTTPException(status_code=400, detail="Invalid invite_code")
    invite_code = invite_code.strip()
    if not INVITE_CODE_RE.fullmatch(invite_code):
        raise HTTPException(status_code=400, detail="Invalid invite_code")

    if not isinstance(username, str) or not USERNAME_RE.fullmatch(username):
        raise HTTPException(status_code=400, detail="Invalid username")

    if (
        not isinstance(password, str)
        or len(password) < MIN_PASSWORD_LEN
        or len(password) > MAX_PASSWORD_LEN
    ):
        raise HTTPException(status_code=400, detail="Invalid password")

    clean_display_name: Optional[str] = None
    if raw_display_name is not None:
        if not isinstance(raw_display_name, str):
            raise HTTPException(status_code=400, detail="Invalid display_name")
        sanitized = _sanitize_display_name(raw_display_name)
        if len(sanitized) > MAX_DISPLAY_NAME_LEN:
            raise HTTPException(status_code=400, detail="display_name is too long")
        if sanitized:
            clean_display_name = sanitized

    db_path = get_invites_db_path()
    now = int(time.time())
    invite_row, reserve_status = await asyncio.to_thread(
        _db_reserve_invite_slot,
        db_path,
        invite_code,
        now,
    )
    if reserve_status == "not_found":
        raise HTTPException(status_code=404, detail="Invite not found")
    if reserve_status == "gone" or invite_row is None:
        raise HTTPException(status_code=410, detail="Invite is expired or no longer valid")

    slot_reserved = True
    try:
        shared_secret = get_synapse_registration_shared_secret()
        if not shared_secret:
            logger.error("Registration failed: shared secret is not configured")
            raise HTTPException(status_code=503, detail="Registration service unavailable")

        register_url = f"{get_synapse_internal_url()}/_synapse/admin/v1/register"
        timeout = get_synapse_timeout_sec()

        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                nonce_resp = await client.get(register_url)
                if nonce_resp.status_code != 200:
                    logger.error("Synapse register nonce error: status=%s", nonce_resp.status_code)
                    raise HTTPException(status_code=502, detail="Registration failed")

                try:
                    nonce_data = nonce_resp.json()
                except Exception:
                    raise HTTPException(status_code=502, detail="Registration failed") from None

                nonce = nonce_data.get("nonce") if isinstance(nonce_data, dict) else None
                if not isinstance(nonce, str) or not nonce:
                    raise HTTPException(status_code=502, detail="Registration failed")

                mac = _compute_registration_mac(shared_secret, nonce, username, password)
                synapse_body = {
                    "nonce": nonce,
                    "username": username,
                    "password": password,
                    "displayname": clean_display_name or username,
                    "admin": False,
                    "mac": mac,
                }
                reg_resp = await client.post(register_url, json=synapse_body)
        except HTTPException:
            raise
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            logger.warning("Synapse registration unavailable: %s", type(exc).__name__)
            raise HTTPException(status_code=503, detail="Registration service unavailable") from None

        if reg_resp.status_code != 200:
            errcode = None
            try:
                err_data = reg_resp.json()
                if isinstance(err_data, dict):
                    errcode = err_data.get("errcode")
            except Exception:
                errcode = None

            if errcode == "M_USER_IN_USE" or reg_resp.status_code == 400:
                raise HTTPException(status_code=409, detail="Этот логин уже занят")

            logger.error("Synapse register rejected: status=%s", reg_resp.status_code)
            raise HTTPException(status_code=502, detail="Registration failed")

        user_id = f"@{username}:{get_domain()}"
        try:
            reg_data = reg_resp.json()
            if isinstance(reg_data, dict) and isinstance(reg_data.get("user_id"), str) and reg_data["user_id"]:
                user_id = reg_data["user_id"]
        except Exception:
            pass

        slot_reserved = False
        return {
            "user_id": user_id,
            "inviter_id": str(invite_row["created_by"]),
            "inviter_name": str(invite_row["created_by_name"]),
        }
    finally:
        if slot_reserved:
            try:
                await asyncio.to_thread(_db_release_invite_slot, db_path, invite_code)
            except Exception as exc:
                logger.error("Failed to rollback invite slot: %s", type(exc).__name__)


@app.post("/api/push-test")
async def push_test(
    request: Request,
    authorization: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Unauthorized")

    user_id, _ = await authenticate_synapse_user(token, fetch_display_name=False)

    if not _push_test_rate_limiter.allow(user_id, get_push_test_rate_limit_per_min()):
        raise HTTPException(status_code=429, detail="Too Many Requests")

    payload = await _read_json_object(request, allow_empty=True)
    action = payload.get("action")
    if not isinstance(action, str) or action not in ("start", "stop"):
        raise HTTPException(status_code=400, detail="Invalid action")

    raw_room_id = payload.get("room_id")
    clean_room_id: Optional[str] = None
    if raw_room_id is not None:
        if not isinstance(raw_room_id, str) or len(raw_room_id) > 255:
            raise HTTPException(status_code=400, detail="Invalid room_id")
        if any(unicodedata.category(ch).startswith("C") for ch in raw_room_id):
            raise HTTPException(status_code=400, detail="Invalid room_id")
        stripped_room = raw_room_id.strip()
        if stripped_room:
            clean_room_id = stripped_room

    valid_devices = await _fetch_user_webpush_devices(token)
    sygnal_url = get_sygnal_internal_url()

    if action == "stop":
        remembered_room = await _cancel_user_push_test(user_id)
        target_room = clean_room_id or remembered_room or "!push_test:gaziva"
        if valid_devices:
            end_event_id = f"$pushtest_end_{secrets.token_hex(8)}"
            try:
                await _post_sygnal_push_notification(
                    sygnal_url=sygnal_url,
                    base_devices=valid_devices,
                    room_id=target_room,
                    event_id=end_event_id,
                    event_type="ru.gaziva.call.ring_end",
                    sound="ring_end",
                )
            except (httpx.TimeoutException, httpx.RequestError) as exc:
                logger.warning("Sygnal push-test stop failed: %s", type(exc).__name__)
        return {"ok": True}

    # action == "start"
    if not valid_devices:
        raise HTTPException(
            status_code=400,
            detail="На сервере нет активной Web Push подписки для этого аккаунта",
        )

    delay_sec = _parse_clamped_float(
        payload.get("delay_sec"),
        default=5.0,
        min_val=0.0,
        max_val=15.0,
        field_name="delay_sec",
    )
    duration_sec = _parse_clamped_float(
        payload.get("duration_sec"),
        default=12.0,
        min_val=6.0,
        max_val=20.0,
        field_name="duration_sec",
    )
    target_room = clean_room_id or "!push_test:gaziva"
    ring_event_id = f"$pushtest_{secrets.token_hex(8)}"
    end_event_id = f"$pushtest_end_{secrets.token_hex(8)}"

    await _cancel_user_push_test(user_id)

    async def _runner() -> None:
        current_task = asyncio.current_task()
        try:
            await _push_test_sleep(delay_sec)
            await _post_sygnal_push_notification(
                sygnal_url=sygnal_url,
                base_devices=valid_devices,
                room_id=target_room,
                event_id=ring_event_id,
                event_type="ru.gaziva.call.ring",
                sound="ring",
            )
            await _push_test_sleep(duration_sec)
            await _post_sygnal_push_notification(
                sygnal_url=sygnal_url,
                base_devices=valid_devices,
                room_id=target_room,
                event_id=end_event_id,
                event_type="ru.gaziva.call.ring_end",
                sound="ring_end",
            )
        except asyncio.CancelledError:
            raise
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            logger.warning("Sygnal push-test delivery error: %s", type(exc).__name__)
        except Exception as exc:
            logger.error("Unexpected push-test task error: %s", type(exc).__name__)
        finally:
            if _active_push_tests.get(user_id) is current_task:
                _active_push_tests.pop(user_id, None)
                _active_push_test_rooms.pop(user_id, None)

    task = asyncio.create_task(_runner())
    _active_push_tests[user_id] = task
    _active_push_test_rooms[user_id] = target_room

    return {
        "ok": True,
        "devices": len(valid_devices),
        "delay_sec": delay_sec,
        "duration_sec": duration_sec,
    }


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
