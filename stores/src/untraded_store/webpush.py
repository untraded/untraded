# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Web Push (RFC 8030): a notification of the installed app, sent to a browser that subscribed.
Shared by the API, which checks a subscription before keeping it, and the worker, which sends.

A browser that accepts the notifications gives a `PushSubscription`: the address of its push
service (`endpoint`) and two keys (`p256dh`, `auth`). The message is encrypted for that browser
only (RFC 8291, `aes128gcm`, by `http_ece`) and signed with the instance's VAPID key (RFC 8292,
by `py_vapid`): the push service reads neither the text nor who the player is.

The address is the browser's, so whoever calls the API chooses it. So:
- only the push services of the browsers are called (`PUSH_HOSTS`), over HTTPS on port 443, with
  no user, port or fragment in the address (`check_endpoint`): the worker is never made to call
  another host, an address of the server's own network included;
- a redirect is never followed (`http.client` follows none);
- answers are read up to `MAX_ANSWER` bytes, within a deadline (`DEADLINE_S`);
- the errors carry a status or the name of an exception, never the address (it identifies the
  browser at its push service).

Without the VAPID keys (`UNTRADED_VAPID_PUBLIC_KEY`, `UNTRADED_VAPID_PRIVATE_KEY`,
`UNTRADED_VAPID_SUBJECT`), the channel is off: `Vapid.from_env` gives None.
"""

from __future__ import annotations

import base64
import binascii
import http.client
import json
import os
import re
import ssl
import time
import urllib.parse
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

import http_ece  # type: ignore[import-untyped]
import py_vapid  # type: ignore[import-untyped]
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from untraded_store import discord

PUSH_HOSTS = (
    "fcm.googleapis.com",  # Chrome, Opera, Brave, Samsung Internet (Android and desktop)
    "updates.push.services.mozilla.com",  # Firefox
    "web.push.apple.com",  # Safari (macOS, and iOS for an app on the home screen)
    ".notify.windows.com",  # Edge (Windows Push Notification Services, many hosts)
)
"""The push services called: a host equal to one of these, or ending with one starting with a
dot. A browser of another push service cannot subscribe."""
TTL = 24 * 60 * 60
"""How long the push service keeps a message for a browser that is offline: one day."""
TIMEOUT_S = 5.0
DEADLINE_S = 10.0
MAX_ANSWER = 1 << 14
MAX_ENDPOINT = 1024
MAX_PAYLOAD = 3000
"""Bytes of JSON at most before encryption: push services take about 4 kB once encrypted."""
VAPID_LIFETIME_S = 12 * 60 * 60
"""How long a VAPID signature is valid (RFC 8292 allows 24 hours at most)."""
HOSTNAME = re.compile(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+", re.ASCII)
"""A host name as DNS has them (`urlsplit` gives it in lower case): no other character passes."""
B64URL = re.compile(r"[A-Za-z0-9_-]+={0,2}", re.ASCII)
SUBJECT = re.compile(r"(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https://[A-Za-z0-9.-]+)", re.ASCII)
"""A `mailto:` address, or a site's https origin without a path or a port (py_vapid's own rule)."""


class InvalidSubscriptionError(ValueError):
    """Not a subscription this server accepts. Never carries what was given."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class PushError(Exception):
    """A message was not delivered to the push service. Never holds the address."""


class SubscriptionGoneError(PushError):
    """The push service no longer knows the subscription (404, 410): it is deleted."""

    def __init__(self, status: int) -> None:
        super().__init__(f"subscription gone (HTTP {status})")
        self.status = status


class PushRefusedError(PushError):
    """The push service refuses this message for good (a 4xx): a VAPID key that is not the one
    the browser subscribed with, for one. The subscription is kept."""

    def __init__(self, status: int) -> None:
        super().__init__(f"refused (HTTP {status})")
        self.status = status


class PushRateLimitedError(PushError):
    """The push service asks to wait `retry_after` seconds (429)."""

    def __init__(self, retry_after: float) -> None:
        super().__init__(f"rate limited for {retry_after:.0f} s")
        self.retry_after = retry_after


class PushUnreachableError(PushError):
    """No usable answer for now: the network, a timeout, a 5xx."""


def b64url_decode(value: str) -> bytes:
    """Base64url, with or without its padding; `ValueError` otherwise."""
    if B64URL.fullmatch(value) is None:
        raise ValueError("not base64url")
    try:
        return base64.urlsafe_b64decode(value.rstrip("=") + "=" * (-len(value.rstrip("=")) % 4))
    except (binascii.Error, ValueError) as error:
        raise ValueError("not base64url") from error


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def allowed_host(host: str) -> bool:
    """Whether `host` is one of the push services (`PUSH_HOSTS`)."""
    host = host.lower()
    return any(
        host.endswith(known) if known.startswith(".") else host == known for known in PUSH_HOSTS
    )


def check_endpoint(endpoint: str) -> urllib.parse.SplitResult:
    """The address of a push service, parsed, or `InvalidSubscriptionError`
    (`endpoint_invalid`, or `push_service_unknown` for a host not in `PUSH_HOSTS`)."""
    if (
        not isinstance(endpoint, str)
        or len(endpoint) > MAX_ENDPOINT
        or any(c.isspace() or ord(c) < 0x20 or ord(c) > 0x7E or c == "\\" for c in endpoint)
    ):
        raise InvalidSubscriptionError("endpoint_invalid")
    try:
        parts = urllib.parse.urlsplit(endpoint)
        port = parts.port
    except ValueError:
        raise InvalidSubscriptionError("endpoint_invalid") from None
    if (
        parts.scheme != "https"
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or port not in (None, 443)
        or parts.fragment
        or not parts.path.startswith("/")
    ):
        raise InvalidSubscriptionError("endpoint_invalid")
    if HOSTNAME.fullmatch(parts.hostname) is None or not allowed_host(parts.hostname):
        raise InvalidSubscriptionError("push_service_unknown")
    return parts


def check_keys(p256dh: str, auth: str) -> None:
    """The browser's keys: a P-256 public key, uncompressed (65 bytes), and a 16-byte secret, in
    base64url; `InvalidSubscriptionError` (`keys_invalid`) otherwise."""
    try:
        key = b64url_decode(p256dh)
        secret = b64url_decode(auth)
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), key)
    except (ValueError, TypeError):
        raise InvalidSubscriptionError("keys_invalid") from None
    if len(key) != 65 or key[0] != 4 or len(secret) != 16:
        raise InvalidSubscriptionError("keys_invalid")


@dataclass(frozen=True)
class Subscription:
    """A browser to send to, as it subscribed."""

    endpoint: str = field(repr=False)
    p256dh: str = field(repr=False)
    auth: str = field(repr=False)


BROWSERS = (
    ("Edg/", "Edge"),
    ("EdgA/", "Edge"),
    ("EdgiOS/", "Edge"),
    ("OPR/", "Opera"),
    ("SamsungBrowser/", "Samsung Internet"),
    ("Firefox/", "Firefox"),
    ("FxiOS/", "Firefox"),
    ("CriOS/", "Chrome"),
    ("Chrome/", "Chrome"),
    ("Safari/", "Safari"),
)
SYSTEMS = (
    ("Android", "Android"),
    ("iPhone", "iPhone"),
    ("iPad", "iPad"),
    ("Windows", "Windows"),
    ("CrOS", "ChromeOS"),
    ("Mac OS X", "macOS"),
    ("Macintosh", "macOS"),
    ("Linux", "Linux"),
)


def label(user_agent: str | None) -> str:
    """A short name of the browser and its system ("Firefox · Windows"), from the `User-Agent`
    header, to tell the player's devices apart; "" when neither is known. The header itself is
    never kept."""
    agent = (user_agent or "")[:512]
    browser = next((name for token, name in BROWSERS if token in agent), None)
    system = next((name for token, name in SYSTEMS if token in agent), None)
    return " · ".join(part for part in (browser, system) if part)


@dataclass(frozen=True)
class Vapid:
    """The instance's VAPID keys: the public one, which browsers subscribe with, and the private
    one, which signs each request."""

    public_key: str
    """Base64url, uncompressed P-256 point (65 bytes): what `PushManager.subscribe` takes as
    `applicationServerKey`."""
    private_key: str = field(repr=False)
    """Base64url, the 32-byte private scalar."""
    subject: str
    """A `mailto:` address or the site's https address: how a push service reaches the
    instance's admin."""

    def __post_init__(self) -> None:
        if not public_key_valid(self.public_key):
            raise ValueError("UNTRADED_VAPID_PUBLIC_KEY is not a P-256 public key in base64url")
        try:
            secret = b64url_decode(self.private_key)
        except ValueError:
            raise ValueError("UNTRADED_VAPID_PRIVATE_KEY is not base64url") from None
        if len(secret) != 32:
            raise ValueError("UNTRADED_VAPID_PRIVATE_KEY is not a 32-byte P-256 private key")
        derived = ec.derive_private_key(int.from_bytes(secret, "big"), ec.SECP256R1())
        if b64url(_point(derived.public_key())) != b64url(b64url_decode(self.public_key)):
            raise ValueError("the VAPID private key does not match the public key")
        # py_vapid checks the subject again at each signature: what it refuses is refused here,
        # at start, rather than failing every send.
        check = getattr(py_vapid, "_check_sub", lambda _: True)  # private: may go one day
        if SUBJECT.fullmatch(self.subject) is None or not check(self.subject):
            raise ValueError(
                "UNTRADED_VAPID_SUBJECT must be a mailto: address or an https://host origin "
                "(no path, no port, no trailing slash)"
            )

    @classmethod
    def from_env(cls) -> Vapid | None:
        """The keys of the environment; None when the three variables are not all set (the
        channel is off). A value set but wrong is refused (`ValueError`)."""
        public = os.environ.get("UNTRADED_VAPID_PUBLIC_KEY", "").strip()
        private = os.environ.get("UNTRADED_VAPID_PRIVATE_KEY", "").strip()
        subject = os.environ.get("UNTRADED_VAPID_SUBJECT", "").strip()
        if not (public and private and subject):
            return None
        return cls(public, private, subject)

    @classmethod
    def generate(cls, subject: str) -> Vapid:
        """A new pair of keys (`untraded-worker vapid-keys`)."""
        key = ec.generate_private_key(ec.SECP256R1())
        secret = key.private_numbers().private_value.to_bytes(32, "big")
        return cls(b64url(_point(key.public_key())), b64url(secret), subject)

    def authorization(self, audience: str, now: float | None = None) -> str:
        """The `Authorization` header of a request to the push service at `audience`
        (`https://host`)."""
        signer = py_vapid.Vapid02.from_raw(self.private_key.rstrip("=").encode("ascii"))
        expires = int(now if now is not None else time.time()) + VAPID_LIFETIME_S
        headers = signer.sign({"sub": self.subject, "aud": audience, "exp": expires})
        return str(headers["Authorization"])


def _point(key: ec.EllipticCurvePublicKey) -> bytes:
    return key.public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint
    )


def public_key_valid(value: str) -> bool:
    try:
        point = b64url_decode(value)
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    except (ValueError, TypeError):
        return False
    return len(point) == 65 and point[0] == 4


def encrypt(subscription: Subscription, payload: bytes) -> bytes:
    """The message for this browser only (RFC 8291, aes128gcm), with a new key of our own."""
    return bytes(
        http_ece.encrypt(
            payload,
            salt=os.urandom(16),
            private_key=ec.generate_private_key(ec.SECP256R1()),
            dh=b64url_decode(subscription.p256dh),
            auth_secret=b64url_decode(subscription.auth),
            version="aes128gcm",
        )
    )


@dataclass(frozen=True)
class Reply:
    status: int
    retry_after: str | None = None


Transport = Callable[[str, str, Mapping[str, str], bytes], Reply]
"""Sends one POST (host, path with its query, headers, body) and returns the answer; tests replace
it, so that no test ever calls a push service."""


def _post(
    host: str, path: str, headers: Mapping[str, str], body: bytes, deadline: float
) -> discord.Reply:
    connection = http.client.HTTPSConnection(
        host, 443, timeout=TIMEOUT_S, context=ssl.create_default_context()
    )
    try:
        connection.request("POST", path, body=body, headers=dict(headers))
        answer = connection.getresponse()
        received = 0
        while received < MAX_ANSWER:
            if time.monotonic() > deadline:
                raise TimeoutError("deadline")
            chunk = answer.read1(MAX_ANSWER - received)
            if not chunk:
                break
            received += len(chunk)
        return discord.Reply(answer.status, b"", answer.getheader("Retry-After"))
    finally:
        connection.close()


def https(host: str, path: str, headers: Mapping[str, str], body: bytes) -> Reply:
    """One HTTPS POST to a push service, certificate checked, no redirect followed, over within
    `DEADLINE_S`."""
    deadline = time.monotonic() + DEADLINE_S
    answer = discord.within(DEADLINE_S, lambda: _post(host, path, headers, body, deadline))
    return Reply(answer.status, answer.retry_after)


def _retry_after(value: str | None) -> float:
    try:
        seconds = float(value) if value is not None else 60.0
    except ValueError:
        return 60.0
    return min(max(seconds, 1.0), 3600.0) if seconds == seconds else 60.0


def send(
    vapid: Vapid,
    subscription: Subscription,
    message: Mapping[str, Any],
    transport: Transport = https,
    *,
    ttl: int = TTL,
) -> None:
    """Sends `message` (JSON) to the browser. Returns once the push service accepted it, or
    raises `SubscriptionGoneError`, `PushRefusedError`, `PushRateLimitedError` or
    `PushUnreachableError`; `InvalidSubscriptionError` for a subscription that does not pass the
    checks any more."""
    parts = check_endpoint(subscription.endpoint)
    check_keys(subscription.p256dh, subscription.auth)
    payload = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(payload) > MAX_PAYLOAD:
        raise ValueError("message too long for a push")
    host = str(parts.hostname)
    path = parts.path + (f"?{parts.query}" if parts.query else "")
    headers = {
        "Authorization": vapid.authorization(f"https://{host}"),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": str(ttl),
        "Urgency": "normal",
        "User-Agent": discord.USER_AGENT,
    }
    try:
        reply = transport(host, path, headers, encrypt(subscription, payload))
    except (OSError, http.client.HTTPException) as error:
        raise PushUnreachableError(type(error).__name__) from None
    if 200 <= reply.status < 300:
        return
    if reply.status in (404, 410):
        raise SubscriptionGoneError(reply.status)
    if reply.status == 429:
        raise PushRateLimitedError(_retry_after(reply.retry_after))
    if 400 <= reply.status < 500 and reply.status != 408:
        raise PushRefusedError(reply.status)
    raise PushUnreachableError(f"HTTP {reply.status}")
