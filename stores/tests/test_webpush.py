# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Web Push: which subscriptions are accepted, the encryption and the VAPID signature, and what
the push services' answers mean. No test calls a push service: the transport is replaced."""

from __future__ import annotations

import json
from collections.abc import Mapping

import http_ece  # type: ignore[import-untyped]
import py_vapid  # type: ignore[import-untyped]
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from untraded_store import webpush
from untraded_store.webpush import (
    InvalidSubscriptionError,
    Reply,
    Subscription,
    Vapid,
    b64url,
    check_endpoint,
    check_keys,
)

VAPID = Vapid.generate("mailto:admin@example.org")
FCM = "https://fcm.googleapis.com/fcm/send/abc:def-ghi"


def browser() -> tuple[ec.EllipticCurvePrivateKey, bytes, Subscription]:
    """A browser's keys and its subscription."""
    key = ec.generate_private_key(ec.SECP256R1())
    auth = bytes(range(16))
    public = webpush._point(key.public_key())
    return key, auth, Subscription(FCM, b64url(public), b64url(auth))


class Fake:
    def __init__(self, *replies: Reply) -> None:
        self.replies = list(replies) or [Reply(201)]
        self.calls: list[tuple[str, str, dict[str, str], bytes]] = []

    def __call__(self, host: str, path: str, headers: Mapping[str, str], body: bytes) -> Reply:
        self.calls.append((host, path, dict(headers), body))
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]


@pytest.mark.parametrize(
    "endpoint",
    [
        FCM,
        "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
        "https://web.push.apple.com/QGx3",
        "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
        "https://FCM.googleapis.com:443/fcm/send/x",
    ],
)
def test_the_browsers_push_services_are_accepted(endpoint: str) -> None:
    assert check_endpoint(endpoint).scheme == "https"


@pytest.mark.parametrize(
    ("endpoint", "reason"),
    [
        ("http://fcm.googleapis.com/fcm/send/x", "endpoint_invalid"),
        ("https://fcm.googleapis.com:8443/fcm/send/x", "endpoint_invalid"),
        ("https://user@fcm.googleapis.com/fcm/send/x", "endpoint_invalid"),
        ("https://fcm.googleapis.com/fcm/send/x#y", "endpoint_invalid"),
        ("https://fcm.googleapis.com/a b", "endpoint_invalid"),
        ("https://fcm.googleapis.com/" + "a" * 1100, "endpoint_invalid"),
        ("https://localhost/push", "push_service_unknown"),
        ("https://127.0.0.1/push", "push_service_unknown"),
        ("https://169.254.169.254/latest/meta-data", "push_service_unknown"),
        ("https://fcm.googleapis.com.evil.example/x", "push_service_unknown"),
        ("https://evilnotify.windows.com/x", "push_service_unknown"),
        ("https://notify.windows.com.evil.example/x", "push_service_unknown"),
        ("javascript:alert(1)", "endpoint_invalid"),
        ("https://evil.example\\.notify.windows.com/x", "endpoint_invalid"),
        ("https://evil%2eexample.notify.windows.com/x", "push_service_unknown"),
        ("https://evil_.notify.windows.com/x", "push_service_unknown"),
    ],
)
def test_any_other_address_is_refused(endpoint: str, reason: str) -> None:
    with pytest.raises(InvalidSubscriptionError) as refused:
        check_endpoint(endpoint)
    assert refused.value.reason == reason
    assert endpoint not in str(refused.value)


def test_the_keys_must_be_a_p256_point_and_a_16_byte_secret() -> None:
    _, _, subscription = browser()
    check_keys(subscription.p256dh, subscription.auth)
    check_keys(subscription.p256dh + "=", subscription.auth + "==")  # padding is fine
    for p256dh, auth in [
        (subscription.p256dh, b64url(bytes(15))),
        (b64url(bytes(65)), subscription.auth),  # not on the curve
        (subscription.p256dh[:-4], subscription.auth),
        ("not base64!", subscription.auth),
    ]:
        with pytest.raises(InvalidSubscriptionError):
            check_keys(p256dh, auth)


def test_the_label_names_the_browser_and_its_system_only() -> None:
    chrome = (
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Mobile Safari/537.36"
    )
    assert webpush.label(chrome) == "Chrome · Android"
    firefox = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"
    assert webpush.label(firefox) == "Firefox · Windows"
    edge = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0"
    assert webpush.label(edge) == "Edge · Windows"
    iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Safari/604.1"
    assert webpush.label(iphone) == "Safari · iPhone"
    assert webpush.label(None) == ""
    assert webpush.label("curl/8.0") == ""


def test_the_vapid_keys_are_checked_at_start(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("PUBLIC_KEY", "PRIVATE_KEY", "SUBJECT"):
        monkeypatch.delenv(f"UNTRADED_VAPID_{name}", raising=False)
    assert Vapid.from_env() is None
    monkeypatch.setenv("UNTRADED_VAPID_PUBLIC_KEY", VAPID.public_key)
    assert Vapid.from_env() is None  # all three, or the channel is off
    monkeypatch.setenv("UNTRADED_VAPID_PRIVATE_KEY", VAPID.private_key)
    monkeypatch.setenv("UNTRADED_VAPID_SUBJECT", "https://instance.example")
    assert Vapid.from_env() == Vapid(
        VAPID.public_key, VAPID.private_key, "https://instance.example"
    )
    other = Vapid.generate("mailto:a@b.c")
    with pytest.raises(ValueError, match="does not match"):
        Vapid(VAPID.public_key, other.private_key, "mailto:a@b.c")
    for subject in (
        "admin@example.org",
        "https://instance.example/",
        "https://instance.example/path",
        "https://instance.example:8443",
        "mailto:a@b",
    ):
        with pytest.raises(ValueError, match="SUBJECT"):
            Vapid(VAPID.public_key, VAPID.private_key, subject)
    with pytest.raises(ValueError, match="PUBLIC"):
        Vapid("nope", VAPID.private_key, "mailto:a@b.c")
    assert VAPID.private_key not in repr(VAPID)


def test_a_message_is_encrypted_for_the_browser_and_signed() -> None:
    key, auth, subscription = browser()
    fake = Fake()
    webpush.send(VAPID, subscription, {"title": "Session analysée", "url": "/sessions/x"}, fake)
    [(host, path, headers, body)] = fake.calls
    assert (host, path) == ("fcm.googleapis.com", "/fcm/send/abc:def-ghi")
    assert headers["Content-Encoding"] == "aes128gcm"
    assert headers["TTL"] == str(24 * 3600)
    # Only the browser reads it.
    clear = http_ece.decrypt(body, private_key=key, auth_secret=auth, version="aes128gcm")
    assert json.loads(clear) == {"title": "Session analysée", "url": "/sessions/x"}
    assert b"Session" not in body
    # The push service checks the signature against the public key browsers subscribed with.
    scheme, _, rest = headers["Authorization"].partition(" ")
    assert scheme == "vapid"
    assert f"k={VAPID.public_key}" in rest
    assert py_vapid.Vapid02.verify(headers["Authorization"])
    token = rest.split(",")[0].removeprefix("t=")
    claims = json.loads(webpush.b64url_decode(token.split(".")[1]))
    assert claims["aud"] == "https://fcm.googleapis.com"
    assert claims["sub"] == "mailto:admin@example.org"


def test_the_query_of_an_address_is_kept() -> None:
    _, _, subscription = browser()
    wns = Subscription(
        "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
        subscription.p256dh,
        subscription.auth,
    )
    fake = Fake()
    webpush.send(VAPID, wns, {"title": "t"}, fake)
    assert fake.calls[0][:2] == ("wns2-par02p.notify.windows.com", "/w/?token=BQYAAA")


@pytest.mark.parametrize(
    ("reply", "error"),
    [
        (Reply(404), webpush.SubscriptionGoneError),
        (Reply(410), webpush.SubscriptionGoneError),
        (Reply(403), webpush.PushRefusedError),
        (Reply(413), webpush.PushRefusedError),
        (Reply(429, "120"), webpush.PushRateLimitedError),
        (Reply(500), webpush.PushUnreachableError),
        (Reply(408), webpush.PushUnreachableError),
        (Reply(301), webpush.PushUnreachableError),  # a redirect is never followed
    ],
)
def test_the_answers_of_a_push_service(reply: Reply, error: type[Exception]) -> None:
    _, _, subscription = browser()
    with pytest.raises(error) as raised:
        webpush.send(VAPID, subscription, {"title": "t"}, Fake(reply))
    assert "fcm.googleapis.com" not in str(raised.value)
    if isinstance(raised.value, webpush.PushRateLimitedError):
        assert raised.value.retry_after == 120


def test_a_network_failure_names_no_address() -> None:
    _, _, subscription = browser()

    def down(host: str, path: str, headers: Mapping[str, str], body: bytes) -> Reply:
        raise ConnectionRefusedError(f"cannot reach https://{host}{path}")

    with pytest.raises(webpush.PushUnreachableError) as raised:
        webpush.send(VAPID, subscription, {"title": "t"}, down)
    assert str(raised.value) == "ConnectionRefusedError"


def test_a_stored_subscription_is_checked_again_before_sending() -> None:
    _, _, subscription = browser()
    elsewhere = Subscription("https://10.0.0.1/push", subscription.p256dh, subscription.auth)
    fake = Fake()
    with pytest.raises(InvalidSubscriptionError):
        webpush.send(VAPID, elsewhere, {"title": "t"}, fake)
    assert fake.calls == []


def test_a_site_origin_signs_as_well_as_an_address() -> None:
    _, _, subscription = browser()
    keys = Vapid(VAPID.public_key, VAPID.private_key, "https://instance.example")
    fake = Fake()
    webpush.send(keys, subscription, {"title": "t"}, fake)
    assert py_vapid.Vapid02.verify(fake.calls[0][2]["Authorization"])
