# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What a request may cost the API, without a database: the size of a body, whoever sends it, and
the checks of a player's codes."""

from __future__ import annotations

import importlib
import pkgutil
import time
import uuid
from collections.abc import Iterator

import pytest
from fastapi import APIRouter
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

import untraded_api
from untraded_api import onboarding
from untraded_api.app import create_app
from untraded_api.deps import BODY_MAX, STREAMED
from untraded_api.settings import Settings
from untraded_api.team_stratbook import ExecIn, StratIn

SETTINGS = Settings(
    database_url="postgresql://unused", public_url="http://testserver", web_url="http://web"
)
RECEIVES_FILES = {("POST", "/uploads"), ("POST", "/teams/{slug}/clips")}


@pytest.fixture
def client() -> TestClient:
    """Never entered: the database is not opened, so nothing here may need it."""
    return TestClient(create_app(SETTINGS))


def chunks(size: int) -> Iterator[bytes]:
    for _ in range(0, size, 100_000):
        yield bytes(100_000)


def test_a_large_body_is_refused_before_anyone_signs_in(client: TestClient) -> None:
    json = {"Content-Type": "application/json"}
    declared = client.post("/me/consent", content=bytes(BODY_MAX + 1), headers=json)
    assert declared.status_code == 413
    # Without a Content-Length, the bytes are counted as they arrive.
    streamed = client.post("/me/consent", content=chunks(3 * BODY_MAX), headers=json)
    assert streamed.status_code == 413


def test_the_routes_that_receive_files_still_ask_who_sends_them(client: TestClient) -> None:
    params = {"name": "a.dem.zst", "mode": "faceit", "played_at": "2026-10-24T20:00:00Z"}
    demo = client.post("/uploads", params=params, content=bytes(2 * BODY_MAX))
    assert demo.status_code == 401
    assert client.post("/teams/t/clips", content=bytes(2 * BODY_MAX)).status_code == 401


def test_no_other_route_takes_more() -> None:
    routers = {
        id(value): value
        for module in pkgutil.iter_modules(untraded_api.__path__, "untraded_api.")
        for value in vars(importlib.import_module(module.name)).values()
        if isinstance(value, APIRouter)
    }
    routes = [r for one in routers.values() for r in one.routes if isinstance(r, APIRoute)]
    own = {
        (method, route.path): route.max_body_size
        for route in routes
        if route.max_body_size is not None
        for method in route.methods or ()
    }
    assert len(routes) > 100
    assert own == dict.fromkeys(RECEIVES_FILES, STREAMED)


def test_the_longest_strat_and_exec_fit() -> None:
    line = "\U0001f600" * 1_000  # 4 bytes a character
    who = {"kind": "k" * 16, "role": "r" * 32, "user_id": "u" * 64}
    step = {"who": who, "text": line}
    common = {"map": line, "side": line, "title": line, "notes": line * 10}
    common |= {"video_url": "u" * 2_000}
    strat = StratIn.model_validate(
        common | {"kind": line, "steps": [step] * 50, "tags": [line] * 50}
    )
    exec_ = ExecIn.model_validate(
        common
        | {"site": line, "timing": line, "steps": [line] * 50}
        | {"tasks": [step | {"lineup_id": "l" * 64}] * 50}
    )
    for longest in (strat, exec_):
        assert len(longest.model_dump_json().encode()) < BODY_MAX


def test_the_pages_of_the_api_are_off(client: TestClient) -> None:
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404


def test_a_player_has_their_codes_checked_a_few_times_an_hour(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = 1_000.0
    monkeypatch.setattr(time, "monotonic", lambda: now)
    checks, player, other = onboarding.Checks(), uuid.uuid4(), uuid.uuid4()
    assert all(checks.allow(player) for _ in range(onboarding.CHECKS_PER_HOUR))
    assert not checks.allow(player)
    assert checks.allow(other)
    now += 3_600
    assert checks.allow(player)
