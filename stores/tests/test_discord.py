# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's Discord webhook: which addresses are accepted, what is sent, how Discord's answers
are read. No test calls Discord: the transport is replaced."""

from __future__ import annotations

import json
import threading
import time
import uuid

import pytest

from untraded_store import discord
from untraded_store.discord import Reply, Webhook

KEY = bytes(range(32))
ID = "123456789012345678"
TOKEN = "aB3_-" * 13 + "xyz"
ADDRESS = f"https://discord.com/api/webhooks/{ID}/{TOKEN}"
HOOK = Webhook(ID, TOKEN)
TEAM = uuid.UUID(int=1)


class Fake:
    """A transport that records the requests and answers from a list (the last one repeats)."""

    def __init__(self, *replies: Reply | Exception) -> None:
        self.replies = list(replies) or [Reply(200, b'{"id": "42"}')]
        self.calls: list[tuple[str, str, bytes | None]] = []

    def __call__(self, method: str, path: str, body: bytes | None) -> Reply:
        self.calls.append((method, path, body))
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, Exception):
            raise reply
        return reply


@pytest.mark.parametrize(
    "address",
    [
        ADDRESS,
        f"  {ADDRESS}\n",
        f"{ADDRESS}/",
        f"https://discordapp.com/api/webhooks/{ID}/{TOKEN}",
        f"https://ptb.discord.com/api/webhooks/{ID}/{TOKEN}",
        f"https://canary.discord.com/api/v10/webhooks/{ID}/{TOKEN}",
    ],
)
def test_discords_own_forms_are_one_address(address: str) -> None:
    webhook = discord.parse(address)
    assert (webhook.id, webhook.token) == (ID, TOKEN)
    assert webhook.address == ADDRESS


@pytest.mark.parametrize(
    "address",
    [
        "",
        "discord",
        f"http://discord.com/api/webhooks/{ID}/{TOKEN}",
        f"https://discord.com.evil.example/api/webhooks/{ID}/{TOKEN}",
        f"https://evil.example/api/webhooks/{ID}/{TOKEN}",
        f"https://evil.example/https://discord.com/api/webhooks/{ID}/{TOKEN}",
        f"https://discord.com@evil.example/api/webhooks/{ID}/{TOKEN}",
        f"https://user@discord.com/api/webhooks/{ID}/{TOKEN}",
        f"https://discord.com:8443/api/webhooks/{ID}/{TOKEN}",
        f"https://xdiscord.com/api/webhooks/{ID}/{TOKEN}",
        f"https://discord.co/api/webhooks/{ID}/{TOKEN}",
        f"https://DISCORD.com/api/webhooks/{ID}/{TOKEN}",
        f"https://discord.com/api/webhooks/{ID}/{TOKEN}?wait=true",
        f"https://discord.com/api/webhooks/{ID}/{TOKEN}#x",
        f"https://discord.com/api/webhooks/{ID}/{TOKEN}/slack",
        f"https://discord.com/api/webhooks/{ID}/../../users/@me",
        f"https://discord.com/api/webhooks/{ID}/{TOKEN}\nhttps://evil.example",
        f"https://discord.com/api/webhooks/{ID}/tok en{TOKEN}",
        f"https://discord.com/api/webhooks/abc/{TOKEN}",
        f"https://discord.com/api/webhooks/{ID}/short",
        f"https://discord.com/api/webhooks/{ID}/{TOKEN}%2F..",
        f"https://discord.com/api/webhooks/\u0661\u0662\u0663456789012345678/{TOKEN}",
        f"https://discord.com/api/channels/{ID}/messages",
    ],
)
def test_anything_else_is_refused_without_being_quoted(address: str) -> None:
    with pytest.raises(discord.InvalidWebhookError) as refused:
        discord.parse(address)
    assert TOKEN not in str(refused.value)


def test_the_token_stays_out_of_the_webhooks_repr() -> None:
    assert TOKEN not in repr(HOOK)
    assert TOKEN not in str(HOOK)


def test_the_sealed_address_opens_for_its_team_only() -> None:
    sealed = discord.seal(KEY, HOOK, TEAM)
    assert TOKEN.encode() not in sealed
    assert discord.open_sealed(KEY, sealed, TEAM) == HOOK
    for key, team in ((KEY, uuid.UUID(int=2)), (bytes(32), TEAM)):
        with pytest.raises(discord.SealedError) as refused:
            discord.open_sealed(key, sealed, team)
        assert refused.value.__cause__ is None
    with pytest.raises(discord.SealedError):
        discord.open_sealed(KEY, b"\x01" + bytes(40), TEAM)


def test_a_sealed_value_that_is_no_webhook_address_is_not_called() -> None:
    from untraded_store import secrets_box

    sealed = secrets_box.encrypt(KEY, "https://evil.example/hook", str(TEAM))
    with pytest.raises(discord.SealedError):
        discord.open_sealed(KEY, sealed, TEAM)


def test_a_message_mentions_nobody_whatever_the_caller_asked() -> None:
    fake = Fake()
    sent = discord.post(
        HOOK, {"content": "@everyone", "allowed_mentions": {"parse": ["everyone"]}}, fake
    )
    assert sent == "42"
    ((method, path, body),) = fake.calls
    assert (method, path) == ("POST", f"/api/webhooks/{ID}/{TOKEN}?wait=true")
    assert body is not None
    assert json.loads(body)["allowed_mentions"] == {"parse": []}


def test_checking_and_deleting_call_the_webhook_and_nothing_else() -> None:
    fake = Fake(Reply(200, b"{}"), Reply(204, b""))
    discord.check(HOOK, fake)
    discord.delete(HOOK, "42", fake)
    assert fake.calls == [
        ("GET", f"/api/webhooks/{ID}/{TOKEN}", None),
        ("DELETE", f"/api/webhooks/{ID}/{TOKEN}/messages/42", None),
    ]
    with pytest.raises(ValueError, match="message id"):
        discord.delete(HOOK, "42/../..", fake)
    assert len(fake.calls) == 2


@pytest.mark.parametrize("status", [401, 403, 404])
def test_a_webhook_discord_no_longer_knows_is_gone(status: int) -> None:
    for call in (
        lambda fake: discord.check(HOOK, fake),
        lambda fake: discord.post(HOOK, {}, fake),
        lambda fake: discord.delete(HOOK, "42", fake),
    ):
        with pytest.raises(discord.WebhookGoneError) as gone:
            call(Fake(Reply(status, b'{"code": 10015}')))
        assert gone.value.status == status
        assert TOKEN not in str(gone.value)


@pytest.mark.parametrize(
    "reply",
    [
        Reply(404, b'{"message": "Unknown Webhook", "code": 10015}'),
        Reply(401, b'{"message": "Invalid Webhook Token", "code": 50027}'),
    ],
)
def test_only_discords_own_codes_say_the_webhook_is_gone(reply: Reply) -> None:
    with pytest.raises(discord.WebhookGoneError):
        discord.post(HOOK, {}, Fake(reply))


@pytest.mark.parametrize(
    "reply",
    [
        Reply(403, b"<html>Access denied</html>"),
        Reply(403, b""),
        Reply(401, b""),
        Reply(404, b"Not Found"),
        Reply(404, b'{"message": "someone else", "code": "10015"}'),
        Reply(403, b'{"code": true}'),
        Reply(408, b'{"code": 50035}'),
        Reply(401, b'{"message": "401: Unauthorized", "code": 0}'),
        Reply(400, b'{"message": "internal network error", "code": 40333}'),
        Reply(503, b'{"code": 10015}'),
    ],
)
def test_a_refusal_that_is_not_discords_own_is_a_failure_for_now(reply: Reply) -> None:
    for call in (
        lambda fake: discord.check(HOOK, fake),
        lambda fake: discord.post(HOOK, {}, fake),
        lambda fake: discord.delete(HOOK, "42", fake),
    ):
        with pytest.raises(discord.UnreachableError):
            call(Fake(reply))


@pytest.mark.parametrize(
    ("reply", "code"),
    [
        (
            Reply(
                400,
                b'{"message": "Webhooks posted to forum channels must have a '
                b'thread_name or thread_id", "code": 220001}',
            ),
            220001,
        ),
        (Reply(400, b'{"message": "Invalid Form Body", "code": 50035}'), 50035),
        (Reply(403, b'{"message": "Missing Permissions", "code": 50013}'), 50013),
        (Reply(404, b'{"message": "Unknown Channel", "code": 10003}'), 10003),
    ],
)
def test_a_request_discord_refuses_for_good_is_not_tried_again(reply: Reply, code: int) -> None:
    with pytest.raises(discord.WebhookUnusableError) as refused:
        discord.post(HOOK, {}, Fake(reply))
    assert (refused.value.status, refused.value.code) == (reply.status, code)
    assert TOKEN not in str(refused.value)
    assert not isinstance(refused.value, (discord.UnreachableError, discord.WebhookGoneError))


def test_a_call_ends_at_its_deadline_whatever_it_waits_for() -> None:
    release = threading.Event()

    def stuck() -> Reply:
        release.wait(30)  # a name that does not resolve, an answer that never ends
        return Reply(200, b"{}")

    started = time.monotonic()
    with pytest.raises(TimeoutError):
        discord.within(0.05, stuck)
    assert time.monotonic() - started < 5
    release.set()
    assert discord.within(5, lambda: Reply(204, b"")) == Reply(204, b"")
    with pytest.raises(ConnectionResetError):
        discord.within(5, lambda: (_ for _ in ()).throw(ConnectionResetError("reset")))
    # A deadline is a failure for now, as any timeout, and says nothing of the address.
    assert issubclass(TimeoutError, OSError)


def test_a_message_already_deleted_is_no_failure() -> None:
    discord.delete(HOOK, "42", Fake(Reply(404, b'{"code": 10008}')))


def test_a_429_gives_discords_delay_bounded() -> None:
    cases = [
        (Reply(429, b'{"retry_after": 2.5}'), 2.5),
        (Reply(429, b"", "7"), 7.0),
        (Reply(429, b'{"retry_after": 0.01}'), 1.0),
        (Reply(429, b'{"retry_after": 1e9}'), 3600.0),
        (Reply(429, b"not json", "soon"), 60.0),
        (Reply(429, b'{"retry_after": NaN}'), 60.0),
    ]
    for reply, expected in cases:
        with pytest.raises(discord.RateLimitedError) as limited:
            discord.post(HOOK, {}, Fake(reply))
        assert limited.value.retry_after == expected


@pytest.mark.parametrize(
    "reply",
    [
        Reply(500, b""),
        Reply(400, b'{"message": "bad"}'),
        Reply(301, b""),
        Reply(200, b"<html>"),
        Reply(200, b'{"id": 42}'),
        Reply(200, b'{"id": "../x"}'),
        TimeoutError(f"timed out reading {ADDRESS}"),
        ConnectionResetError(f"reset {ADDRESS}"),
    ],
)
def test_no_usable_answer_is_unreachable_and_never_quotes_the_address(
    reply: Reply | Exception,
) -> None:
    with pytest.raises(discord.UnreachableError) as failed:
        discord.post(HOOK, {}, Fake(reply))
    assert TOKEN not in str(failed.value)
    assert failed.value.__cause__ is None
    assert failed.value.__context__ is None or failed.value.__suppress_context__


def test_a_redirect_is_not_followed() -> None:
    fake = Fake(Reply(302, b""))
    with pytest.raises(discord.UnreachableError):
        discord.check(HOOK, fake)
    assert len(fake.calls) == 1


def test_free_text_is_one_plain_line() -> None:
    assert discord.escape("Team One") == "Team One"
    assert discord.escape("@everyone") == "@\u200beveryone"
    assert discord.escape("<@123> <#5>") == "\\<@\u200b123\\> \\<\\#5\\>"
    assert discord.escape("**bold** _it_ `code` ~~no~~ ||spoiler||") == (
        "\\*\\*bold\\*\\* \\_it\\_ \\`code\\` \\~\\~no\\~\\~ \\|\\|spoiler\\|\\|"
    )
    assert discord.escape("[x](https://evil.example)") == "\\[x\\]\\(https\\://evil\\.example\\)"
    assert discord.escape("a\nb\r\n# c\t\u202ed\u200be") == "a b \\# c d e"
    assert discord.escape("x" * 200) == "x" * 80
    assert discord.escape("- a") == "\\- a"
    assert discord.escape("1. discord.gg/x") == "1\\. discord\\.gg/x"
    assert discord.escape(":smile: \\o/") == "\\:smile\\: \\\\o/"
