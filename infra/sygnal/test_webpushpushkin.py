from __future__ import annotations

import asyncio
import contextlib
import dataclasses
import fnmatch
import importlib.util
import json
import os
import re
import sys
import tempfile
import types
import unittest
from base64 import urlsafe_b64encode
from hashlib import blake2s
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple
from unittest import mock


def _install_sygnal_stubs_if_missing() -> None:
    """
    Lightweight stdlib shims for Twisted, pywebpush, py_vapid, prometheus_client,
    matrix_common, and sygnal when running unit tests outside the Sygnal Docker container.
    """
    if "matrix_common" not in sys.modules:
        mc_mod = types.ModuleType("matrix_common")
        mc_regex_mod = types.ModuleType("matrix_common.regex")

        def glob_to_regex(glob_str: str) -> re.Pattern[str]:
            return re.compile(fnmatch.translate(glob_str))

        mc_regex_mod.glob_to_regex = glob_to_regex  # type: ignore[attr-defined]
        mc_mod.regex = mc_regex_mod  # type: ignore[attr-defined]
        sys.modules["matrix_common"] = mc_mod
        sys.modules["matrix_common.regex"] = mc_regex_mod

    if "prometheus_client" not in sys.modules:
        prom_mod = types.ModuleType("prometheus_client")

        class _NoopMetric:
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                pass

            @contextlib.contextmanager
            def time(self) -> Any:
                yield

            @contextlib.contextmanager
            def track_inprogress(self) -> Any:
                yield

        prom_mod.Gauge = _NoopMetric  # type: ignore[attr-defined]
        prom_mod.Histogram = _NoopMetric  # type: ignore[attr-defined]
        sys.modules["prometheus_client"] = prom_mod

    if "py_vapid" not in sys.modules:
        vapid_mod = types.ModuleType("py_vapid")

        class VapidException(Exception):
            pass

        class Vapid:
            def __init__(self, key_path: str) -> None:
                self.key_path = key_path

            @classmethod
            def from_file(cls, private_key_file: str) -> "Vapid":
                return cls(private_key_file)

        vapid_mod.Vapid = Vapid  # type: ignore[attr-defined]
        vapid_mod.VapidException = VapidException  # type: ignore[attr-defined]
        sys.modules["py_vapid"] = vapid_mod

    if "pywebpush" not in sys.modules:
        pwp_mod = types.ModuleType("pywebpush")

        class CaseInsensitiveDict(dict):  # type: ignore[type-arg]
            def __init__(self, initial: Optional[Dict[str, Any]] = None) -> None:
                super().__init__()
                if initial:
                    for k, v in initial.items():
                        self[k] = v

            def __setitem__(self, key: str, value: Any) -> None:
                super().__setitem__(key.lower(), value)

            def __getitem__(self, key: str) -> Any:
                return super().__getitem__(key.lower())

            def get(self, key: str, default: Any = None) -> Any:
                return super().get(key.lower(), default)

        def default_webpush(
            subscription_info: Dict[str, Any],
            data: str,
            ttl: int,
            vapid_private_key: Any,
            vapid_claims: Dict[str, Any],
            requests_session: Any,
        ) -> Any:
            # Mirror pywebpush's in-place mutation of vapid_claims
            vapid_claims["aud"] = "https://fcm.googleapis.com"
            vapid_claims["exp"] = 1700000000
            headers = CaseInsensitiveDict(
                {
                    "content-encoding": "aes128gcm",
                    "authorization": "vapid t=stub_jwt, k=stub_pub",
                    "ttl": str(ttl),
                }
            )
            return requests_session.post(
                subscription_info["endpoint"],
                data=data.encode("utf-8"),
                headers=headers,
                timeout=30,
            )

        pwp_mod.CaseInsensitiveDict = CaseInsensitiveDict  # type: ignore[attr-defined]
        pwp_mod.webpush = default_webpush  # type: ignore[attr-defined]
        sys.modules["pywebpush"] = pwp_mod

    if "twisted" not in sys.modules:
        twisted_mod = types.ModuleType("twisted")
        ti_mod = types.ModuleType("twisted.internet")
        defer_mod = types.ModuleType("twisted.internet.defer")
        tw_mod = types.ModuleType("twisted.web")
        tw_client_mod = types.ModuleType("twisted.web.client")
        tw_headers_mod = types.ModuleType("twisted.web.http_headers")
        tw_iweb_mod = types.ModuleType("twisted.web.iweb")

        class FakeDeferred:
            def __init__(self) -> None:
                self._called = False
                self._is_err = False
                self._result: Any = None
                self._callbacks: List[
                    Tuple[
                        Optional[Tuple[Callable[..., Any], Tuple[Any, ...], Dict[str, Any]]],
                        Optional[Tuple[Callable[..., Any], Tuple[Any, ...], Dict[str, Any]]],
                    ]
                ] = []

            @classmethod
            def succeed(cls, value: Any = None) -> "FakeDeferred":
                d = cls()
                d.callback(value)
                return d

            @classmethod
            def fail(cls, err: BaseException) -> "FakeDeferred":
                d = cls()
                d.errback(err)
                return d

            def callback(self, result: Any = None) -> None:
                if self._called:
                    raise RuntimeError("Deferred already called")
                self._called = True
                self._is_err = False
                self._result = result
                self._drain()

            def errback(self, err: BaseException) -> None:
                if self._called:
                    raise RuntimeError("Deferred already called")
                self._called = True
                self._is_err = True
                self._result = err
                self._drain()

            def addCallback(
                self, fn: Callable[..., Any], *args: Any, **kwargs: Any
            ) -> "FakeDeferred":
                self._callbacks.append(((fn, args, kwargs), None))
                if self._called:
                    self._drain()
                return self

            def addErrback(
                self, fn: Callable[..., Any], *args: Any, **kwargs: Any
            ) -> "FakeDeferred":
                self._callbacks.append((None, (fn, args, kwargs)))
                if self._called:
                    self._drain()
                return self

            def addCallbacks(
                self,
                cb: Callable[..., Any],
                eb: Callable[..., Any],
            ) -> "FakeDeferred":
                self._callbacks.append(((cb, (), {}), (eb, (), {})))
                if self._called:
                    self._drain()
                return self

            def _drain(self) -> None:
                while self._callbacks:
                    cb_entry, eb_entry = self._callbacks.pop(0)
                    if not self._is_err and cb_entry is not None:
                        fn, args, kwargs = cb_entry
                        try:
                            self._result = fn(self._result, *args, **kwargs)
                        except BaseException as exc:
                            self._is_err = True
                            self._result = exc
                    elif self._is_err and eb_entry is not None:
                        fn, args, kwargs = eb_entry
                        try:
                            self._result = fn(self._result, *args, **kwargs)
                            self._is_err = False
                        except BaseException as exc:
                            self._is_err = True
                            self._result = exc

            def __await__(self) -> Any:
                if self._called:
                    if self._is_err:
                        raise self._result
                    if False:
                        yield None
                    return self._result
                try:
                    loop = asyncio.get_running_loop()
                except RuntimeError:
                    return (yield self)
                fut: asyncio.Future[Any] = loop.create_future()
                self.addCallbacks(
                    lambda val: fut.set_result(val) if not fut.done() else None,
                    lambda err: fut.set_exception(err) if not fut.done() else None,
                )
                return (yield from fut.__await__())

        def ensureDeferred(coro: Any) -> FakeDeferred:
            result_d = FakeDeferred()

            def _step(send_val: Any = None, exc_val: Optional[BaseException] = None) -> None:
                try:
                    if exc_val is not None:
                        yielded = coro.throw(exc_val)
                    else:
                        yielded = coro.send(send_val)
                except StopIteration as stop:
                    result_d.callback(stop.value)
                    return
                except BaseException as exc:
                    result_d.errback(exc)
                    return

                if isinstance(yielded, FakeDeferred):
                    yielded.addCallbacks(
                        lambda val: _step(send_val=val),
                        lambda err: _step(exc_val=err),
                    )
                elif asyncio.isfuture(yielded):
                    def _on_fut_done(f: "asyncio.Future[Any]") -> None:
                        if f.cancelled():
                            _step(exc_val=asyncio.CancelledError())
                        elif f.exception() is not None:
                            _step(exc_val=f.exception())
                        else:
                            _step(send_val=f.result())

                    yielded.add_done_callback(_on_fut_done)
                else:
                    result_d.errback(
                        TypeError(f"Unsupported yielded value in ensureDeferred: {yielded!r}")
                    )

            _step(None)
            return result_d

        class DeferredSemaphore:
            def __init__(self, tokens: int) -> None:
                self.tokens = tokens
                self.limit = tokens
                self._waiters: List[FakeDeferred] = []

            def acquire(self) -> FakeDeferred:
                if self.tokens > 0:
                    self.tokens -= 1
                    return FakeDeferred.succeed(self)
                d = FakeDeferred()
                self._waiters.append(d)
                return d

            def release(self) -> None:
                if self._waiters:
                    waiter = self._waiters.pop(0)
                    waiter.callback(self)
                else:
                    self.tokens += 1

        class FileBodyProducer:
            def __init__(self, input_file: Any) -> None:
                self._input_file = input_file

            def read_bytes(self) -> bytes:
                pos = self._input_file.tell()
                data = self._input_file.read()
                self._input_file.seek(pos)
                return data

        class HTTPConnectionPool:
            def __init__(self, reactor: Any) -> None:
                self.reactor = reactor
                self.maxPersistentPerHost = 2

        class Headers:
            def __init__(self, raw_headers: Optional[Dict[Any, List[Any]]] = None) -> None:
                self._raw: Dict[bytes, List[bytes]] = {}
                if raw_headers:
                    for k, values in raw_headers.items():
                        kb = k.encode("latin1") if isinstance(k, str) else bytes(k)
                        encoded_vals: List[bytes] = []
                        for v in values:
                            if isinstance(v, str):
                                encoded_vals.append(v.encode("latin1"))
                            elif isinstance(v, bytes):
                                encoded_vals.append(v)
                            else:
                                raise TypeError(
                                    f"Header value for {kb!r} must be str or bytes, got {type(v)}"
                                )
                        self._raw[kb.lower()] = encoded_vals

            def getRawHeaders(
                self, name: Any, default: Optional[List[bytes]] = None
            ) -> Optional[List[bytes]]:
                nb = name.encode("latin1") if isinstance(name, str) else bytes(name)
                return self._raw.get(nb.lower(), default)

        def readBody(response: Any) -> FakeDeferred:
            body = getattr(response, "body", b"")
            return FakeDeferred.succeed(body)

        class IResponse:
            pass

        defer_mod.Deferred = FakeDeferred  # type: ignore[attr-defined]
        defer_mod.DeferredSemaphore = DeferredSemaphore  # type: ignore[attr-defined]
        defer_mod.ensureDeferred = ensureDeferred  # type: ignore[attr-defined]
        defer_mod.succeed = FakeDeferred.succeed  # type: ignore[attr-defined]
        ti_mod.defer = defer_mod  # type: ignore[attr-defined]
        twisted_mod.internet = ti_mod  # type: ignore[attr-defined]

        tw_client_mod.FileBodyProducer = FileBodyProducer  # type: ignore[attr-defined]
        tw_client_mod.HTTPConnectionPool = HTTPConnectionPool  # type: ignore[attr-defined]
        tw_client_mod.readBody = readBody  # type: ignore[attr-defined]
        tw_headers_mod.Headers = Headers  # type: ignore[attr-defined]
        tw_iweb_mod.IResponse = IResponse  # type: ignore[attr-defined]
        tw_mod.client = tw_client_mod  # type: ignore[attr-defined]
        tw_mod.http_headers = tw_headers_mod  # type: ignore[attr-defined]
        tw_mod.iweb = tw_iweb_mod  # type: ignore[attr-defined]
        twisted_mod.web = tw_mod  # type: ignore[attr-defined]

        sys.modules["twisted"] = twisted_mod
        sys.modules["twisted.internet"] = ti_mod
        sys.modules["twisted.internet.defer"] = defer_mod
        sys.modules["twisted.web"] = tw_mod
        sys.modules["twisted.web.client"] = tw_client_mod
        sys.modules["twisted.web.http_headers"] = tw_headers_mod
        sys.modules["twisted.web.iweb"] = tw_iweb_mod

    if "sygnal" not in sys.modules:
        sygnal_mod = types.ModuleType("sygnal")
        exc_mod = types.ModuleType("sygnal.exceptions")
        helper_mod = types.ModuleType("sygnal.helper")
        ctx_mod = types.ModuleType("sygnal.helper.context_factory")
        proxy_pkg = types.ModuleType("sygnal.helper.proxy")
        proxy_mod = types.ModuleType("sygnal.helper.proxy.proxyagent_twisted")
        notif_mod = types.ModuleType("sygnal.notifications")

        class PushkinSetupException(Exception):
            pass

        class ClientTLSOptionsFactory:
            pass

        class ProxyAgent:
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                pass

        class ConcurrencyLimitedPushkin:
            UNDERSTOOD_CONFIG_FIELDS = {"max_inflight_requests"}

            def __init__(
                self, name: str, sygnal: Any, config: Dict[str, Any]
            ) -> None:
                self.name = name
                self.sygnal = sygnal
                self.cfg = config

            def get_config(
                self, key: str, expected_type: type, default: Any = None
            ) -> Any:
                if key not in self.cfg:
                    return default
                val = self.cfg[key]
                if not isinstance(val, expected_type):
                    raise PushkinSetupException(
                        f"Config {key!r} expected {expected_type}, got {type(val)}"
                    )
                return val

        class Tweaks:
            def __init__(self, sound: Optional[str] = None) -> None:
                self.sound = sound

        class Counts:
            def __init__(
                self,
                unread: Optional[int] = None,
                missed_calls: Optional[int] = None,
            ) -> None:
                self.unread = unread
                self.missed_calls = missed_calls

        class Device:
            def __init__(
                self,
                pushkey: str,
                data: Optional[Dict[str, Any]] = None,
                tweaks: Any = None,
                app_id: str = "ru.gaziva.web",
            ) -> None:
                self.app_id = app_id
                self.pushkey = pushkey
                self.data = data
                self.tweaks = tweaks if tweaks is not None else Tweaks()

        class Notification:
            def __init__(
                self,
                *,
                room_id: Optional[str] = "!room1:gaziva.ru",
                event_id: Optional[str] = "$ev1",
                prio: Optional[str] = "normal",
                counts: Any = None,
                room_name: Optional[str] = None,
                room_alias: Optional[str] = None,
                membership: Optional[str] = None,
                sender: Optional[str] = None,
                sender_display_name: Optional[str] = None,
                user_is_target: Optional[bool] = None,
                type: Optional[str] = None,
                content: Optional[Dict[str, Any]] = None,
            ) -> None:
                self.room_id = room_id
                self.event_id = event_id
                self.prio = prio
                self.counts = counts
                self.room_name = room_name
                self.room_alias = room_alias
                self.membership = membership
                self.sender = sender
                self.sender_display_name = sender_display_name
                self.user_is_target = user_is_target
                self.type = type
                self.content = content

        class NotificationContext:
            pass

        exc_mod.PushkinSetupException = PushkinSetupException  # type: ignore[attr-defined]
        ctx_mod.ClientTLSOptionsFactory = ClientTLSOptionsFactory  # type: ignore[attr-defined]
        proxy_mod.ProxyAgent = ProxyAgent  # type: ignore[attr-defined]
        notif_mod.ConcurrencyLimitedPushkin = ConcurrencyLimitedPushkin  # type: ignore[attr-defined]
        notif_mod.Device = Device  # type: ignore[attr-defined]
        notif_mod.Notification = Notification  # type: ignore[attr-defined]
        notif_mod.NotificationContext = NotificationContext  # type: ignore[attr-defined]
        notif_mod.Tweaks = Tweaks  # type: ignore[attr-defined]
        notif_mod.Counts = Counts  # type: ignore[attr-defined]

        sys.modules["sygnal"] = sygnal_mod
        sys.modules["sygnal.exceptions"] = exc_mod
        sys.modules["sygnal.helper"] = helper_mod
        sys.modules["sygnal.helper.context_factory"] = ctx_mod
        sys.modules["sygnal.helper.proxy"] = proxy_pkg
        sys.modules["sygnal.helper.proxy.proxyagent_twisted"] = proxy_mod
        sys.modules["sygnal.notifications"] = notif_mod


_install_sygnal_stubs_if_missing()

WEBPUSHPUSHKIN_PATH = Path(__file__).resolve().parent / "webpushpushkin.py"
_spec = importlib.util.spec_from_file_location(
    "gaziva_webpushpushkin", WEBPUSHPUSHKIN_PATH
)
assert _spec is not None and _spec.loader is not None
wpp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wpp)

from pywebpush import CaseInsensitiveDict  # noqa: E402
from twisted.internet import defer  # noqa: E402
from twisted.web.http_headers import Headers  # noqa: E402


class FakeDelayedCall:
    def __init__(
        self,
        when: float,
        seq_order: int,
        fn: Callable[..., Any],
        args: Tuple[Any, ...],
        kwargs: Dict[str, Any],
    ) -> None:
        self.when = when
        self.seq_order = seq_order
        self.fn = fn
        self.args = args
        self.kwargs = kwargs
        self._cancelled = False
        self._called = False

    def active(self) -> bool:
        return not self._cancelled and not self._called

    def cancel(self) -> None:
        if not self.active():
            raise RuntimeError("DelayedCall is no longer active")
        self._cancelled = True


class FakeReactor:
    """Deterministic Twisted IReactorTime clock queue for testing callLater."""

    def __init__(self) -> None:
        self.now: float = 0.0
        self._counter: int = 0
        self._calls: List[FakeDelayedCall] = []

    def callLater(
        self, delay: float, fn: Callable[..., Any], *args: Any, **kwargs: Any
    ) -> FakeDelayedCall:
        if delay < 0:
            raise ValueError("delay must be non-negative")
        self._counter += 1
        dc = FakeDelayedCall(
            when=self.now + delay,
            seq_order=self._counter,
            fn=fn,
            args=args,
            kwargs=kwargs,
        )
        self._calls.append(dc)
        return dc

    def active_calls(self) -> List[FakeDelayedCall]:
        return [c for c in self._calls if c.active()]

    def advance(self, seconds: float) -> None:
        target = self.now + seconds
        while True:
            due = [c for c in self._calls if c.active() and c.when <= target]
            if not due:
                break
            due.sort(key=lambda c: (c.when, c.seq_order))
            nxt = due[0]
            self.now = nxt.when
            nxt._called = True
            nxt.fn(*nxt.args, **nxt.kwargs)
        self.now = target


@dataclasses.dataclass
class FakeHttpResponse:
    code: int = 201
    body: bytes = b""
    headers: Headers = dataclasses.field(default_factory=Headers)


@dataclasses.dataclass
class CapturedWebPushRequest:
    method: bytes
    uri: bytes
    urgency: Optional[str]
    ttl: Optional[int]
    topic: Optional[bytes]
    payload: Dict[str, Any]


class FakeHttpAgent:
    def __init__(self) -> None:
        self.requests: List[CapturedWebPushRequest] = []
        self.queued_responses: List[Any] = []

    def queue_status(self, code: int, body: bytes = b"") -> None:
        self.queued_responses.append(FakeHttpResponse(code=code, body=body))

    def queue_deferred(self, d: Any) -> None:
        self.queued_responses.append(d)

    def _extract_body(self, body_producer: Any) -> bytes:
        if hasattr(body_producer, "read_bytes"):
            return body_producer.read_bytes()
        if hasattr(body_producer, "_inputFile"):
            return body_producer._inputFile.getvalue()
        raise AssertionError(f"Cannot inspect bodyProducer: {body_producer!r}")

    def request(
        self,
        method: bytes,
        uri: bytes,
        headers: Headers,
        bodyProducer: Any = None,
    ) -> Any:
        raw_bytes = self._extract_body(bodyProducer)
        payload = json.loads(raw_bytes.decode("utf-8"))

        urgency_hdr = headers.getRawHeaders(b"Urgency")
        ttl_hdr = headers.getRawHeaders(b"TTL")
        topic_hdr = headers.getRawHeaders(b"Topic")

        captured = CapturedWebPushRequest(
            method=method,
            uri=uri,
            urgency=urgency_hdr[0].decode("latin1") if urgency_hdr else None,
            ttl=int(ttl_hdr[0].decode("latin1")) if ttl_hdr else None,
            topic=topic_hdr[0] if topic_hdr else None,
            payload=payload,
        )
        self.requests.append(captured)

        if self.queued_responses:
            nxt = self.queued_responses.pop(0)
            if isinstance(nxt, FakeHttpResponse):
                return defer.succeed(nxt)
            return nxt

        return defer.succeed(FakeHttpResponse(code=201, body=b""))


class FakeSygnal:
    def __init__(self, reactor: FakeReactor) -> None:
        self.reactor = reactor
        self.config: Dict[str, Any] = {}


def _make_device(
    pushkey: str = "p256dh_device_key_1",
    sound: Optional[str] = None,
    endpoint: str = "https://fcm.googleapis.com/fcm/send/token-abc",
    auth: str = "auth_secret_xyz",
    extra_data: Optional[Dict[str, Any]] = None,
) -> Any:
    from sygnal.notifications import Device, Tweaks

    data: Dict[str, Any] = {
        "endpoint": endpoint,
        "auth": auth,
        "format": "event_id_only",
    }
    if extra_data:
        data.update(extra_data)
    return Device(pushkey=pushkey, data=data, tweaks=Tweaks(sound=sound))


def _make_notification(
    room_id: Optional[str] = "!callroom:gaziva.ru",
    event_id: Optional[str] = "$ring_event_1",
    prio: Optional[str] = "normal",
    unread: Optional[int] = 1,
    missed_calls: Optional[int] = None,
    **kwargs: Any,
) -> Any:
    from sygnal.notifications import Counts, Notification

    counts = (
        Counts(unread=unread, missed_calls=missed_calls)
        if (unread is not None or missed_calls is not None)
        else None
    )
    return Notification(
        room_id=room_id,
        event_id=event_id,
        prio=prio,
        counts=counts,
        **kwargs,
    )


class WebpushPushkinTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.reactor = FakeReactor()
        self.sygnal = FakeSygnal(self.reactor)
        self.base_epoch = 1_750_000_000.0

        fd, self.vapid_key_path = tempfile.mkstemp(suffix=".pem")
        os.close(fd)
        Path(self.vapid_key_path).write_text("FAKE_VAPID_KEY", encoding="utf-8")

        self.pushkin = wpp.WebpushPushkin(
            "ru.gaziva.web",
            self.sygnal,  # type: ignore[arg-type]
            {
                "type": "webpush",
                "vapid_private_key": self.vapid_key_path,
                "vapid_contact_email": "ops@gaziva.ru",
                "ttl": 86400,
            },
        )
        self.http_agent = FakeHttpAgent()
        self.pushkin.http_agent = self.http_agent

        self.seen_vapid_claim_ids: List[int] = []
        self.seen_vapid_claim_snapshots: List[Dict[str, Any]] = []

        def tracking_webpush(
            subscription_info: Dict[str, Any],
            data: str,
            ttl: int,
            vapid_private_key: Any,
            vapid_claims: Dict[str, Any],
            requests_session: Any,
        ) -> Any:
            # Verify vapid_claims is a fresh unmutated dict on every invocation
            if "aud" in vapid_claims or "exp" in vapid_claims:
                raise AssertionError(
                    f"Reused mutated vapid_claims dict detected: {vapid_claims!r}"
                )
            self.seen_vapid_claim_ids.append(id(vapid_claims))
            self.seen_vapid_claim_snapshots.append(dict(vapid_claims))
            # Mutate in-place just like real pywebpush.webpush()
            vapid_claims["aud"] = "https://fcm.googleapis.com"
            vapid_claims["exp"] = int(self.base_epoch + self.reactor.now) + 43200

            headers = CaseInsensitiveDict(
                {
                    "content-encoding": "aes128gcm",
                    "authorization": "vapid t=jwt_token, k=pub_key",
                    "ttl": str(ttl),
                }
            )
            return requests_session.post(
                subscription_info["endpoint"],
                data=data.encode("utf-8"),
                headers=headers,
                timeout=30,
            )

        self._webpush_patcher = mock.patch.object(wpp, "webpush", side_effect=tracking_webpush)
        self._time_patcher = mock.patch.object(
            wpp.time, "time", side_effect=lambda: self.base_epoch + self.reactor.now
        )
        self._webpush_patcher.start()
        self._time_patcher.start()

    def tearDown(self) -> None:
        self._time_patcher.stop()
        self._webpush_patcher.stop()
        if os.path.exists(self.vapid_key_path):
            os.remove(self.vapid_key_path)

    async def _dispatch(self, n: Any, device: Any) -> List[str]:
        from sygnal.notifications import NotificationContext

        return await self.pushkin._dispatch_notification_unlimited(
            n, device, NotificationContext()
        )

    async def test_urgency_header_mapping(self) -> None:
        # 1. prio="high" without ring tweak -> Urgency: high
        await self._dispatch(
            _make_notification(prio="high", event_id="$e_high"),
            _make_device(sound=None),
        )
        # 2. prio="normal" with sound="ring" -> Urgency: high
        await self._dispatch(
            _make_notification(prio="normal", event_id="$e_ring", room_id="!r_ring:gaziva.ru"),
            _make_device(sound="ring"),
        )
        # 3. prio="normal" with sound="ring_end" -> Urgency: high
        await self._dispatch(
            _make_notification(
                prio="normal", event_id="$e_ring_end", room_id="!r_ring:gaziva.ru"
            ),
            _make_device(sound="ring_end"),
        )
        # 4. prio="low" without ring tweak -> Urgency: low
        await self._dispatch(
            _make_notification(prio="low", event_id="$e_low"),
            _make_device(sound=None),
        )
        # 5. prio="normal" without ring tweak -> Urgency: normal
        await self._dispatch(
            _make_notification(prio="normal", event_id="$e_norm"),
            _make_device(sound=None),
        )
        # 6. prio="normal" with sound="default" -> Urgency: normal
        await self._dispatch(
            _make_notification(prio="normal", event_id="$e_def"),
            _make_device(sound="default"),
        )

        urgencies = [req.urgency for req in self.http_agent.requests]
        self.assertEqual(
            urgencies,
            ["high", "high", "high", "low", "normal", "normal"],
        )

    def test_build_payload_includes_call_metadata_and_omits_plaintext_secrets(self) -> None:
        notif = _make_notification(
            room_id="!secret_room:gaziva.ru",
            event_id="$call_ev_42",
            unread=3,
            missed_calls=1,
            room_name="Confidential Boardroom",
            room_alias="#boardroom:gaziva.ru",
            membership="join",
            sender="@alice:gaziva.ru",
            sender_display_name="Alice Ivanova",
            user_is_target=True,
            type="ru.gaziva.call.ring",
            content={
                "body": "Top secret plaintext message",
                "formatted_body": "<b>Secret</b>",
                "ciphertext": "encrypted_blob",
            },
        )
        ring_device = _make_device(sound="ring")

        payload_initial = wpp.WebpushPushkin._build_payload(notif, ring_device)
        self.assertEqual(payload_initial["room_id"], "!secret_room:gaziva.ru")
        self.assertEqual(payload_initial["event_id"], "$call_ev_42")
        self.assertEqual(payload_initial["unread"], 3)
        self.assertEqual(payload_initial["missed_calls"], 1)
        self.assertEqual(payload_initial["sound"], "ring")
        self.assertEqual(payload_initial["ring_seq"], 0)
        self.assertEqual(payload_initial["pushed_at_ms"], int(self.base_epoch * 1000))

        # Verify explicit repeat ring_seq
        payload_repeat = wpp.WebpushPushkin._build_payload(
            notif, ring_device, ring_seq=5
        )
        self.assertEqual(payload_repeat["ring_seq"], 5)

        # Strictly zero plaintext names, aliases, MXIDs, or message content
        forbidden_keys = {
            "room_name",
            "room_alias",
            "membership",
            "sender",
            "sender_display_name",
            "user_is_target",
            "type",
            "content",
        }
        self.assertTrue(forbidden_keys.isdisjoint(payload_initial.keys()))
        serialized = json.dumps(payload_initial)
        self.assertNotIn("Confidential", serialized)
        self.assertNotIn("Alice", serialized)
        self.assertNotIn("Top secret", serialized)

        # ring_end includes sound & pushed_at_ms without ring_seq
        end_payload = wpp.WebpushPushkin._build_payload(
            notif, _make_device(sound="ring_end")
        )
        self.assertEqual(end_payload["sound"], "ring_end")
        self.assertIn("pushed_at_ms", end_payload)
        self.assertNotIn("ring_seq", end_payload)

    async def test_ring_loop_sends_initial_and_9_repeats_every_6s_with_fresh_vapid_and_short_ttl(
        self,
    ) -> None:
        room_id = "!ringloop:gaziva.ru"
        notif = _make_notification(room_id=room_id, event_id="$ring_start", prio="normal")
        device = _make_device(pushkey="dev_key_loop", sound="ring")

        rejected = await self._dispatch(notif, device)
        self.assertEqual(rejected, [])

        # Initial pulse (ring_seq=0) sent immediately at t=0
        self.assertEqual(len(self.http_agent.requests), 1)
        first = self.http_agent.requests[0]
        self.assertEqual(first.urgency, "high")
        self.assertEqual(first.ttl, 25)
        self.assertEqual(first.payload["sound"], "ring")
        self.assertEqual(first.payload["ring_seq"], 0)
        self.assertEqual(first.payload["pushed_at_ms"], int(self.base_epoch * 1000))

        expected_topic = urlsafe_b64encode(
            blake2s(f"call:{room_id}".encode(), digest_size=22).digest()
        ).rstrip(b"=")
        self.assertEqual(first.topic, expected_topic)
        self.assertLessEqual(len(first.topic or b""), 32)
        self.assertNotIn(b"=", first.topic or b"")

        # Active ring registered with 1 pending timer
        self.assertIn((room_id, "dev_key_loop"), self.pushkin._active_rings)
        self.assertEqual(len(self.reactor.active_calls()), 1)

        # Advance 9 * 6s = 54s step-by-step and verify every repeat pulse
        for expected_seq in range(1, 10):
            self.reactor.advance(6.0)
            self.assertEqual(len(self.http_agent.requests), expected_seq + 1)
            req = self.http_agent.requests[expected_seq]
            self.assertEqual(req.urgency, "high")
            self.assertEqual(req.ttl, 15)
            self.assertEqual(req.topic, expected_topic)
            self.assertEqual(req.payload["sound"], "ring")
            self.assertEqual(req.payload["ring_seq"], expected_seq)
            self.assertEqual(
                req.payload["pushed_at_ms"],
                int((self.base_epoch + expected_seq * 6.0) * 1000),
            )

        # After 9th repeat (54s total, 10 pulses 0..9), _active_rings is cleaned up
        self.assertEqual(self.pushkin._active_rings, {})
        self.assertEqual(self.reactor.active_calls(), [])

        # Advancing another 60s sends zero additional pulses
        self.reactor.advance(60.0)
        self.assertEqual(len(self.http_agent.requests), 10)

        # Every pulse used a distinct fresh vapid_claims dict
        self.assertEqual(len(self.seen_vapid_claim_snapshots), 10)
        for snap in self.seen_vapid_claim_snapshots:
            self.assertEqual(snap, {"sub": "mailto:ops@gaziva.ru"})

    async def test_ring_end_immediately_cancels_active_timers_for_room_and_delivers_high_urgency_end(
        self,
    ) -> None:
        room_a = "!roomA:gaziva.ru"
        room_b = "!roomB:gaziva.ru"
        dev_a1 = _make_device(pushkey="dev_a1", sound="ring")
        dev_a2 = _make_device(pushkey="dev_a2", sound="ring")
        dev_b1 = _make_device(pushkey="dev_b1", sound="ring")

        # Start ringing on 2 devices in room_a and 1 device in room_b
        await self._dispatch(_make_notification(room_id=room_a, event_id="$ra_ring"), dev_a1)
        await self._dispatch(_make_notification(room_id=room_a, event_id="$ra_ring"), dev_a2)
        await self._dispatch(_make_notification(room_id=room_b, event_id="$rb_ring"), dev_b1)
        self.assertEqual(len(self.http_agent.requests), 3)

        # Advance 12s -> ring_seq=1 and ring_seq=2 sent for all 3 (3 + 6 = 9 requests)
        self.reactor.advance(12.0)
        self.assertEqual(len(self.http_agent.requests), 9)

        # Now send ring_end for room_a
        end_dev = _make_device(pushkey="dev_a1", sound="ring_end")
        await self._dispatch(
            _make_notification(room_id=room_a, event_id="$ra_end", prio="normal"),
            end_dev,
        )

        # Both devices in room_a are cancelled immediately; room_b remains active!
        self.assertNotIn((room_a, "dev_a1"), self.pushkin._active_rings)
        self.assertNotIn((room_a, "dev_a2"), self.pushkin._active_rings)
        self.assertIn((room_b, "dev_b1"), self.pushkin._active_rings)

        end_req = self.http_agent.requests[-1]
        expected_topic_a = urlsafe_b64encode(
            blake2s(f"call:{room_a}".encode(), digest_size=22).digest()
        ).rstrip(b"=")
        self.assertEqual(end_req.urgency, "high")
        self.assertEqual(end_req.ttl, 60)
        self.assertEqual(end_req.topic, expected_topic_a)
        self.assertEqual(end_req.payload["sound"], "ring_end")

        count_before_advance = len(self.http_agent.requests)
        # Advance 60s -> ZERO further ring pulses for room_a; only room_b finishes its remaining 7 repeats
        self.reactor.advance(60.0)
        subsequent = self.http_agent.requests[count_before_advance:]
        self.assertTrue(all(r.payload["room_id"] == room_b for r in subsequent))
        self.assertEqual(len(subsequent), 7)
        self.assertEqual(self.pushkin._active_rings, {})

    async def test_ring_end_during_inflight_initial_ring_prevents_scheduling_repeats(
        self,
    ) -> None:
        room_id = "!inflight:gaziva.ru"
        inflight_d = defer.Deferred()
        self.http_agent.queue_deferred(inflight_d)

        ring_task = asyncio.create_task(
            self._dispatch(
                _make_notification(room_id=room_id, event_id="$ring_inflight"),
                _make_device(pushkey="dev_inflight", sound="ring"),
            )
        )
        await asyncio.sleep(0)
        self.assertIn((room_id, "dev_inflight"), self.pushkin._active_rings)

        # ring_end arrives while ring_seq=0 HTTP request is still in-flight
        await self._dispatch(
            _make_notification(room_id=room_id, event_id="$end_inflight"),
            _make_device(pushkey="dev_inflight", sound="ring_end"),
        )
        self.assertEqual(self.pushkin._active_rings, {})

        # Complete the in-flight initial ring HTTP response
        inflight_d.callback(FakeHttpResponse(code=201, body=b""))
        await ring_task

        # Must NOT schedule any repeat timers
        self.assertEqual(self.pushkin._active_rings, {})
        self.assertEqual(self.reactor.active_calls(), [])
        self.reactor.advance(30.0)
        self.assertEqual(len(self.http_agent.requests), 2)  # 1 initial + 1 ring_end

    async def test_http_410_on_initial_or_repeat_pulse_stops_repeats_and_cleans_up(
        self,
    ) -> None:
        # Case A: HTTP 410 on initial ring_seq=0
        room_init = "!gone_initial:gaziva.ru"
        self.http_agent.queue_status(410, b"Gone")
        with self.assertLogs(wpp.logger, level="WARNING"):
            rejected = await self._dispatch(
                _make_notification(room_id=room_init, event_id="$ev_410_init"),
                _make_device(pushkey="dead_key_1", sound="ring"),
            )
        self.assertEqual(rejected, ["dead_key_1"])
        self.assertEqual(self.pushkin._active_rings, {})
        self.assertEqual(self.reactor.active_calls(), [])
        self.reactor.advance(30.0)
        self.assertEqual(len(self.http_agent.requests), 1)

        # Case B: 201 on ring_seq=0, 201 on ring_seq=1, then 410 on ring_seq=2
        room_rep = "!gone_repeat:gaziva.ru"
        self.http_agent.queue_status(201)
        self.http_agent.queue_status(201)
        self.http_agent.queue_status(410, b"Subscription expired")

        rejected_rep = await self._dispatch(
            _make_notification(room_id=room_rep, event_id="$ev_410_rep"),
            _make_device(pushkey="expiring_key_2", sound="ring"),
        )
        self.assertEqual(rejected_rep, [])
        self.assertIn((room_rep, "expiring_key_2"), self.pushkin._active_rings)

        # t + 6s: ring_seq=1 succeeds (201)
        self.reactor.advance(6.0)
        self.assertIn((room_rep, "expiring_key_2"), self.pushkin._active_rings)
        self.assertEqual(len(self.http_agent.requests), 3)

        # t + 12s: ring_seq=2 gets 410 -> immediately stops and cleans up _active_rings
        with self.assertLogs(wpp.logger, level="WARNING"):
            self.reactor.advance(6.0)
        self.assertEqual(len(self.http_agent.requests), 4)
        self.assertEqual(self.pushkin._active_rings, {})
        self.assertEqual(self.reactor.active_calls(), [])

        # Advancing another 60s sends zero further requests
        self.reactor.advance(60.0)
        self.assertEqual(len(self.http_agent.requests), 4)

    async def test_new_ring_on_same_device_replaces_previous_ring_without_duplicate_timers(
        self,
    ) -> None:
        room_id = "!replace_room:gaziva.ru"
        device = _make_device(pushkey="dev_replace", sound="ring")

        await self._dispatch(
            _make_notification(room_id=room_id, event_id="$call_1"),
            device,
        )
        self.reactor.advance(6.0)  # $call_1 sends ring_seq=0 and ring_seq=1
        self.assertEqual(len(self.http_agent.requests), 2)

        # Second call arrives on same room + device while first call timer is active
        await self._dispatch(
            _make_notification(room_id=room_id, event_id="$call_2"),
            device,
        )
        self.assertEqual(len(self.reactor.active_calls()), 1)
        self.assertEqual(
            self.pushkin._active_rings[(room_id, "dev_replace")]["event_id"],
            "$call_2",
        )

        # Advance full 60s: ONLY $call_2 fires its 9 repeats (no duplicate $call_1 pulses)
        self.reactor.advance(60.0)
        call2_reqs = self.http_agent.requests[2:]
        self.assertEqual(len(call2_reqs), 10)
        self.assertEqual([r.payload["ring_seq"] for r in call2_reqs], list(range(10)))
        self.assertTrue(all(r.payload["event_id"] == "$call_2" for r in call2_reqs))
        self.assertEqual(self.pushkin._active_rings, {})

    async def test_http_500_or_exception_on_repeat_stops_cleanly_without_unhandled_error(
        self,
    ) -> None:
        room_id = "!err_repeat:gaziva.ru"
        device = _make_device(pushkey="dev_err", sound="ring")

        # Initial 201, then 500 on first repeat
        self.http_agent.queue_status(201)
        self.http_agent.queue_status(500, b"Upstream FCM 500")
        await self._dispatch(
            _make_notification(room_id=room_id, event_id="$ev_500"),
            device,
        )
        with self.assertLogs(wpp.logger, level="WARNING"):
            self.reactor.advance(6.0)

        self.assertEqual(self.pushkin._active_rings, {})
        self.assertEqual(self.reactor.active_calls(), [])
        self.reactor.advance(30.0)
        self.assertEqual(len(self.http_agent.requests), 2)


if __name__ == "__main__":
    unittest.main()
