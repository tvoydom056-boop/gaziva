# -*- coding: utf-8 -*-
# Copyright 2021 The Matrix.org Foundation C.I.C.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
import json
import logging
import os.path
import time
from base64 import urlsafe_b64encode
from hashlib import blake2s
from io import BytesIO
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Pattern, Tuple
from urllib.parse import urlparse

from matrix_common.regex import glob_to_regex
from prometheus_client import Gauge, Histogram
from py_vapid import Vapid, VapidException
from pywebpush import CaseInsensitiveDict, webpush
from twisted.internet import defer
from twisted.internet.defer import DeferredSemaphore
from twisted.web.client import FileBodyProducer, HTTPConnectionPool, readBody
from twisted.web.http_headers import Headers
from twisted.web.iweb import IResponse

from sygnal.exceptions import PushkinSetupException
from sygnal.helper.context_factory import ClientTLSOptionsFactory
from sygnal.helper.proxy.proxyagent_twisted import ProxyAgent
from sygnal.notifications import (
    ConcurrencyLimitedPushkin,
    Device,
    Notification,
    NotificationContext,
)

if TYPE_CHECKING:
    from sygnal.sygnal import Sygnal

QUEUE_TIME_HISTOGRAM = Histogram(
    "sygnal_webpush_queue_time",
    "Time taken waiting for a connection to WebPush endpoint",
)

SEND_TIME_HISTOGRAM = Histogram(
    "sygnal_webpush_request_time", "Time taken to send HTTP request to WebPush endpoint"
)

PENDING_REQUESTS_GAUGE = Gauge(
    "sygnal_pending_webpush_requests",
    "Number of WebPush requests waiting for a connection",
)

ACTIVE_REQUESTS_GAUGE = Gauge(
    "sygnal_active_webpush_requests", "Number of WebPush requests in flight"
)

logger = logging.getLogger(__name__)

DEFAULT_MAX_CONNECTIONS = 20
DEFAULT_TTL = 15 * 60  # in seconds
# Max payload size is 4096
MAX_BODY_LENGTH = 1000
MAX_CIPHERTEXT_LENGTH = 2000

RING_INITIAL_TTL = 25
RING_REPEAT_TTL = 15
RING_END_MAX_TTL = 60
RING_REPEAT_INTERVAL_SEC = 6.0
MAX_RING_REPEATS = 9


class WebpushPushkin(ConcurrencyLimitedPushkin):
    """
    Pushkin that relays notifications to Web Push endpoints (Google FCM / Apple Web Push),
    with RFC 8030 Urgency: high wake-up and server-side call-ringer pulses.
    """

    UNDERSTOOD_CONFIG_FIELDS = {
        "type",
        "max_connections",
        "vapid_private_key",
        "vapid_contact_email",
        "allowed_endpoints",
        "ttl",
    } | ConcurrencyLimitedPushkin.UNDERSTOOD_CONFIG_FIELDS

    def __init__(self, name: str, sygnal: "Sygnal", config: Dict[str, Any]):
        super().__init__(name, sygnal, config)

        nonunderstood = self.cfg.keys() - self.UNDERSTOOD_CONFIG_FIELDS
        if nonunderstood:
            logger.warning(
                "The following configuration fields are not understood: %s",
                nonunderstood,
            )

        self.http_pool = HTTPConnectionPool(reactor=sygnal.reactor)
        self.max_connections = self.get_config(
            "max_connections", int, DEFAULT_MAX_CONNECTIONS
        )
        self.connection_semaphore = DeferredSemaphore(self.max_connections)
        self.http_pool.maxPersistentPerHost = self.max_connections

        tls_client_options_factory = ClientTLSOptionsFactory()

        # use the Sygnal global proxy configuration
        proxy_url = sygnal.config.get("proxy")

        self.http_agent = ProxyAgent(
            reactor=sygnal.reactor,
            pool=self.http_pool,
            contextFactory=tls_client_options_factory,
            proxy_url_str=proxy_url,
        )
        self.http_request_factory = HttpRequestFactory()

        self.allowed_endpoints: Optional[List[Pattern[str]]] = None
        allowed_endpoints = self.get_config("allowed_endpoints", list)
        if allowed_endpoints:
            self.allowed_endpoints = list(map(glob_to_regex, allowed_endpoints))

        privkey_filename = self.get_config("vapid_private_key", str)
        if not privkey_filename:
            raise PushkinSetupException("'vapid_private_key' not set in config")
        if not os.path.exists(privkey_filename):
            raise PushkinSetupException("path in 'vapid_private_key' does not exist")
        try:
            self.vapid_private_key = Vapid.from_file(private_key_file=privkey_filename)
        except VapidException as e:
            raise PushkinSetupException("invalid 'vapid_private_key' file") from e
        self.vapid_contact_email = self.get_config("vapid_contact_email", str)
        if not self.vapid_contact_email:
            raise PushkinSetupException("'vapid_contact_email' not set in config")
        self.ttl = self.get_config("ttl", int, DEFAULT_TTL)

        # Active call-ringer state keyed by (room_id, device.pushkey)
        self._active_rings: Dict[Tuple[str, str], Dict[str, Any]] = {}

    @staticmethod
    def _get_sound_tweak(device: Device) -> Optional[str]:
        tweaks = getattr(device, "tweaks", None)
        if isinstance(tweaks, dict):
            sound = tweaks.get("sound")
        else:
            sound = getattr(tweaks, "sound", None)
        if isinstance(sound, str):
            stripped = sound.strip()
            return stripped if stripped else None
        return None

    @staticmethod
    def _compute_urgency(n: Notification, sound_tweak: Optional[str]) -> str:
        if sound_tweak in ("ring", "ring_end") or getattr(n, "prio", None) == "high":
            return "high"
        if getattr(n, "prio", None) == "low":
            return "low"
        return "normal"

    def _compute_ttl(self, sound_tweak: Optional[str], ring_seq: int = 0) -> int:
        if sound_tweak == "ring":
            return RING_INITIAL_TTL if ring_seq == 0 else RING_REPEAT_TTL
        if sound_tweak == "ring_end":
            return min(self.ttl, RING_END_MAX_TTL)
        return self.ttl

    @staticmethod
    def _compute_topic(
        n: Notification, device: Device, sound_tweak: Optional[str]
    ) -> Optional[bytes]:
        # RFC 8030 §5.4 restricts Topic to 1*32(ALPHA / DIGIT / "-" / "_") without '=' padding
        # (Apple web.push.apple.com rejects trailing '=' with 400 BadWebPushTopic).
        if n.room_id and sound_tweak in ("ring", "ring_end"):
            return urlsafe_b64encode(
                blake2s(f"call:{n.room_id}".encode(), digest_size=22).digest()
            ).rstrip(b"=")
        if (
            n.room_id
            and isinstance(device.data, dict)
            and device.data.get("only_last_per_room") is True
        ):
            return urlsafe_b64encode(
                blake2s(n.room_id.encode(), digest_size=22).digest()
            ).rstrip(b"=")
        return None

    def _cancel_ring_for_key(self, key: Tuple[str, str]) -> None:
        state = self._active_rings.pop(key, None)
        if state is None:
            return
        state["cancelled"] = True
        delayed_call = state.get("delayed_call")
        state["delayed_call"] = None
        if delayed_call is not None and delayed_call.active():
            delayed_call.cancel()

    def _cancel_all_rings_for_room(self, room_id: str) -> None:
        matching_keys = [
            key for key in list(self._active_rings.keys()) if key[0] == room_id
        ]
        for key in matching_keys:
            self._cancel_ring_for_key(key)

    def _cleanup_ring_state(
        self, key: Tuple[str, str], state: Dict[str, Any]
    ) -> None:
        state["cancelled"] = True
        delayed_call = state.get("delayed_call")
        state["delayed_call"] = None
        if delayed_call is not None and delayed_call.active():
            delayed_call.cancel()
        if self._active_rings.get(key) is state:
            self._active_rings.pop(key, None)

    def _schedule_next_ring_pulse(
        self,
        *,
        ring_key: Tuple[str, str],
        ring_state: Dict[str, Any],
        ring_seq: int,
        n: Notification,
        device: Device,
        subscription_info: Dict[str, Any],
        endpoint_domain: str,
        topic: Optional[bytes],
    ) -> None:
        if (
            ring_seq > MAX_RING_REPEATS
            or ring_state["cancelled"]
            or self._active_rings.get(ring_key) is not ring_state
        ):
            self._cleanup_ring_state(ring_key, ring_state)
            return

        def _fire() -> None:
            ring_state["delayed_call"] = None
            if (
                ring_state["cancelled"]
                or self._active_rings.get(ring_key) is not ring_state
            ):
                self._cleanup_ring_state(ring_key, ring_state)
                return
            d = defer.ensureDeferred(
                self._send_ring_repeat_pulse(
                    ring_key=ring_key,
                    ring_state=ring_state,
                    ring_seq=ring_seq,
                    n=n,
                    device=device,
                    subscription_info=subscription_info,
                    endpoint_domain=endpoint_domain,
                    topic=topic,
                )
            )
            d.addErrback(self._log_unhandled_ring_error, ring_key, ring_seq)

        ring_state["delayed_call"] = self.sygnal.reactor.callLater(
            RING_REPEAT_INTERVAL_SEC, _fire
        )

    def _log_unhandled_ring_error(
        self, failure: Any, ring_key: Tuple[str, str], ring_seq: int
    ) -> None:
        logger.error(
            "Unhandled error in call ring repeat Deferred (room=%s, seq=%d): %s",
            ring_key[0],
            ring_seq,
            failure,
        )

    async def _send_ring_repeat_pulse(
        self,
        *,
        ring_key: Tuple[str, str],
        ring_state: Dict[str, Any],
        ring_seq: int,
        n: Notification,
        device: Device,
        subscription_info: Dict[str, Any],
        endpoint_domain: str,
        topic: Optional[bytes],
    ) -> None:
        try:
            if (
                ring_state["cancelled"]
                or self._active_rings.get(ring_key) is not ring_state
            ):
                self._cleanup_ring_state(ring_key, ring_state)
                return

            with QUEUE_TIME_HISTOGRAM.time():
                with PENDING_REQUESTS_GAUGE.track_inprogress():
                    await self.connection_semaphore.acquire()
            try:
                if (
                    ring_state["cancelled"]
                    or self._active_rings.get(ring_key) is not ring_state
                ):
                    self._cleanup_ring_state(ring_key, ring_state)
                    return

                payload = WebpushPushkin._build_payload(
                    n, device, ring_seq=ring_seq
                )
                data = json.dumps(payload)
                # pywebpush mutates vapid_claims in-place; construct a fresh dict per pulse
                vapid_claims = {
                    "sub": "mailto:{}".format(self.vapid_contact_email),
                }
                with SEND_TIME_HISTOGRAM.time():
                    with ACTIVE_REQUESTS_GAUGE.track_inprogress():
                        request = webpush(
                            subscription_info=subscription_info,
                            data=data,
                            ttl=RING_REPEAT_TTL,
                            vapid_private_key=self.vapid_private_key,
                            vapid_claims=vapid_claims,
                            requests_session=self.http_request_factory,
                        )
                        response = await request.execute(
                            self.http_agent, "high", topic
                        )
                        response_text = (await readBody(response)).decode()
            finally:
                self.connection_semaphore.release()

            if (
                ring_state["cancelled"]
                or self._active_rings.get(ring_key) is not ring_state
            ):
                self._cleanup_ring_state(ring_key, ring_state)
                return

            reject_pushkey = self._handle_response(
                response,
                response_text,
                device.pushkey,
                endpoint_domain,
                requested_ttl=RING_REPEAT_TTL,
            )
            if reject_pushkey or response.code in (404, 410) or response.code >= 400:
                self._cleanup_ring_state(ring_key, ring_state)
                return

            if ring_seq >= MAX_RING_REPEATS:
                self._cleanup_ring_state(ring_key, ring_state)
                return

            self._schedule_next_ring_pulse(
                ring_key=ring_key,
                ring_state=ring_state,
                ring_seq=ring_seq + 1,
                n=n,
                device=device,
                subscription_info=subscription_info,
                endpoint_domain=endpoint_domain,
                topic=topic,
            )
        except Exception:
            logger.exception(
                "Unexpected error sending repeat call ring pulse (seq=%d) for room %s",
                ring_seq,
                ring_key[0],
            )
            self._cleanup_ring_state(ring_key, ring_state)

    async def _dispatch_notification_unlimited(
        self, n: Notification, device: Device, context: NotificationContext
    ) -> List[str]:
        sound_tweak = self._get_sound_tweak(device)
        if sound_tweak == "ring_end" and n.room_id:
            self._cancel_all_rings_for_room(n.room_id)

        p256dh = device.pushkey
        if not isinstance(device.data, dict):
            logger.warning(
                "Rejecting pushkey %s; device.data is not a dict", device.pushkey
            )
            return [device.pushkey]

        # drop notifications without an event id if requested,
        # see https://github.com/matrix-org/sygnal/issues/186
        if device.data.get("events_only") is True and not n.event_id:
            return []

        endpoint = device.data.get("endpoint")
        auth = device.data.get("auth")

        if not p256dh or not isinstance(endpoint, str) or not isinstance(auth, str):
            logger.warning(
                "Rejecting pushkey; subscription info incomplete or invalid "
                + "(p256dh: %s, endpoint: %r, auth: %r)",
                p256dh,
                endpoint,
                auth,
            )
            return [device.pushkey]

        endpoint_domain = urlparse(endpoint).netloc
        if self.allowed_endpoints:
            allowed = any(
                regex.fullmatch(endpoint_domain) for regex in self.allowed_endpoints
            )
            if not allowed:
                logger.error(
                    "push gateway %s is not in allowed_endpoints, blocking request",
                    endpoint_domain,
                )
                # abort, but don't reject push key
                return []

        subscription_info = {
            "endpoint": endpoint,
            "keys": {"p256dh": p256dh, "auth": auth},
        }
        urgency = self._compute_urgency(n, sound_tweak)
        ttl = self._compute_ttl(sound_tweak, ring_seq=0)
        topic = self._compute_topic(n, device, sound_tweak)

        ring_key: Optional[Tuple[str, str]] = None
        ring_state: Optional[Dict[str, Any]] = None
        if sound_tweak == "ring" and n.room_id:
            ring_key = (n.room_id, p256dh)
            self._cancel_ring_for_key(ring_key)
            ring_state = {
                "cancelled": False,
                "delayed_call": None,
                "event_id": n.event_id,
            }
            self._active_rings[ring_key] = ring_state

        payload = WebpushPushkin._build_payload(
            n, device, ring_seq=0 if sound_tweak == "ring" else None
        )
        data = json.dumps(payload)

        # note that webpush modifies vapid_claims, so make sure it's only used once
        vapid_claims = {
            "sub": "mailto:{}".format(self.vapid_contact_email),
        }
        # we use the semaphore to actually limit the number of concurrent
        # requests, since the HTTPConnectionPool will actually just lead to more
        # requests being created but not pooled – it does not perform limiting.
        try:
            with QUEUE_TIME_HISTOGRAM.time():
                with PENDING_REQUESTS_GAUGE.track_inprogress():
                    await self.connection_semaphore.acquire()
            try:
                with SEND_TIME_HISTOGRAM.time():
                    with ACTIVE_REQUESTS_GAUGE.track_inprogress():
                        request = webpush(
                            subscription_info=subscription_info,
                            data=data,
                            ttl=ttl,
                            vapid_private_key=self.vapid_private_key,
                            vapid_claims=vapid_claims,
                            requests_session=self.http_request_factory,
                        )
                        response = await request.execute(
                            self.http_agent, urgency, topic
                        )
                        response_text = (await readBody(response)).decode()
            finally:
                self.connection_semaphore.release()
        except BaseException:
            if ring_key is not None and ring_state is not None:
                self._cleanup_ring_state(ring_key, ring_state)
            raise

        reject_pushkey = self._handle_response(
            response,
            response_text,
            device.pushkey,
            endpoint_domain,
            requested_ttl=ttl,
        )

        if ring_key is not None and ring_state is not None:
            if (
                reject_pushkey
                or ring_state["cancelled"]
                or self._active_rings.get(ring_key) is not ring_state
            ):
                self._cleanup_ring_state(ring_key, ring_state)
            else:
                self._schedule_next_ring_pulse(
                    ring_key=ring_key,
                    ring_state=ring_state,
                    ring_seq=1,
                    n=n,
                    device=device,
                    subscription_info=subscription_info,
                    endpoint_domain=endpoint_domain,
                    topic=topic,
                )

        if reject_pushkey:
            return [device.pushkey]
        return []

    @staticmethod
    def _build_payload(
        n: Notification,
        device: Device,
        ring_seq: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Build the payload data to be sent.
        Preserves zero-plaintext privacy: only opaque Matrix IDs, unread counts,
        and call-ring timing metadata are included (never room names, display
        names, sender MXIDs, or message bodies).

        Args:
            n: Notification to build the payload for.
            device: Device information to which the constructed payload
                will be sent.
            ring_seq: Optional call-ringer pulse sequence number (0, 1, 2, ...).

        Returns:
            JSON-compatible dict
        """
        payload: Dict[str, Any] = {}

        if isinstance(device.data, dict):
            default_payload = device.data.get("default_payload")
            if isinstance(default_payload, dict):
                payload.update(default_payload)

        for attr in [
            "room_id",
            "event_id",
        ]:
            value = getattr(n, attr, None)
            if value:
                payload[attr] = value

        counts = getattr(n, "counts", None)
        if counts is not None:
            for attr in ["unread", "missed_calls"]:
                count_value = getattr(counts, attr, None)
                if count_value is not None:
                    payload[attr] = count_value

        sound_tweak = WebpushPushkin._get_sound_tweak(device)
        if sound_tweak:
            payload["sound"] = sound_tweak
            payload["pushed_at_ms"] = int(time.time() * 1000)
            if sound_tweak == "ring":
                payload["ring_seq"] = 0 if ring_seq is None else int(ring_seq)
            elif ring_seq is not None:
                payload["ring_seq"] = int(ring_seq)

        return payload

    def _handle_response(
        self,
        response: IResponse,
        response_text: str,
        pushkey: str,
        endpoint_domain: str,
        requested_ttl: Optional[int] = None,
    ) -> bool:
        """
        Logs and determines the outcome of the response

        Returns:
            Boolean whether the pushkey should be rejected
        """
        expected_ttl = self.ttl if requested_ttl is None else requested_ttl
        ttl_response_headers = response.headers.getRawHeaders(b"TTL")
        if ttl_response_headers:
            try:
                ttl_given = int(ttl_response_headers[0])
                if ttl_given != expected_ttl:
                    logger.info(
                        "requested TTL of %d to endpoint %s but got %d",
                        expected_ttl,
                        endpoint_domain,
                        ttl_given,
                    )
            except ValueError:
                pass
        # permanent errors
        if response.code == 404 or response.code == 410:
            logger.warning(
                "Rejecting pushkey %s; subscription is invalid on %s: %d: %s",
                pushkey,
                endpoint_domain,
                response.code,
                response_text,
            )
            return True
        # and temporary ones
        if response.code >= 400:
            logger.warning(
                "webpush request failed for pushkey %s; %s responded with %d: %s",
                pushkey,
                endpoint_domain,
                response.code,
                response_text,
            )
        elif response.code != 201:
            logger.info(
                "webpush request for pushkey %s didn't respond with 201; "
                + "%s responded with %d: %s",
                pushkey,
                endpoint_domain,
                response.code,
                response_text,
            )
        return False


class HttpRequestFactory:
    """
    Provide a post method that matches the API expected from pywebpush.
    """

    def post(
        self,
        endpoint: str,
        data: bytes,
        headers: CaseInsensitiveDict,
        timeout: int,
    ) -> "HttpDelayedRequest":
        """
        Convert the requests-like API to a Twisted API call.

        Args:
            endpoint:
                The full http url to post to
            data:
                the (encrypted) binary body of the request
            headers:
                A (custom) dictionary with the headers.
            timeout:
                Ignored for now
        """
        return HttpDelayedRequest(endpoint, data, headers)


class HttpDelayedRequest:
    """
    Captures the values received from pywebpush for the endpoint request.
    The request isn't immediately executed, to allow adding headers
    not supported by pywebpush, like Topic and Urgency.

    Also provides the interface that pywebpush expects from a response object.
    pywebpush expects a synchronous API, while we use an asynchronous API.

    To keep pywebpush happy we present it with some hardcoded values that
    make its assertions pass even though the HTTP request has not yet been
    made.

    Attributes:
        status_code:
            Defined to be 200 so the pywebpush check to see if is below 202
            passes.
        text:
            Set to None as pywebpush references this field for its logging.
    """

    status_code: int = 200
    text: Optional[str] = None

    def __init__(self, endpoint: str, data: bytes, vapid_headers: CaseInsensitiveDict):
        self.endpoint = endpoint
        self.data = data
        self.vapid_headers = vapid_headers

    def execute(
        self,
        http_agent: ProxyAgent,
        urgency: str = "normal",
        topic: Optional[bytes] = None,
    ) -> "defer.Deferred[IResponse]":
        if isinstance(urgency, bool):
            resolved_urgency = "low" if urgency else "normal"
        elif urgency in ("very-low", "low", "normal", "high"):
            resolved_urgency = urgency
        else:
            resolved_urgency = "normal"

        ttl_header = self.vapid_headers["ttl"]
        if isinstance(ttl_header, int):
            ttl_header = str(ttl_header)

        body_producer = FileBodyProducer(BytesIO(self.data))
        # Convert the headers to the camelcase version.
        headers: Dict[bytes, List[Any]] = {
            b"User-Agent": ["sygnal"],
            b"Content-Encoding": [self.vapid_headers["content-encoding"]],
            b"Authorization": [self.vapid_headers["authorization"]],
            b"TTL": [ttl_header],
            b"Urgency": [resolved_urgency],
        }
        if topic:
            headers[b"Topic"] = [topic]
        return http_agent.request(
            b"POST",
            self.endpoint.encode(),
            headers=Headers(headers),
            bodyProducer=body_producer,
        )
