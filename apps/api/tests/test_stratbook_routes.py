# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The stratbook's routes without a database: they are wired, need a session, and every refusal
of the database has its HTTP status. The rules themselves are tried against PostgreSQL
(`test_team_stratbook.py`)."""

from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from untraded_api.app import create_app
from untraded_api.db import Database
from untraded_api.deps import REFUSAL_STATUS
from untraded_api.settings import Settings
from untraded_api.team_stratbook import ExecIn, LineupIn, StratIn, sendable

SQL = (
    Path(__file__).parents[3]
    / "db"
    / "src"
    / "untraded_db"
    / "migrations"
    / "versions"
    / "0029_team_stratbook.sql"
).read_text(encoding="utf-8")
BOOK = "/teams/team-one/stratbook"
ELEMENT = "00000000-0000-0000-0000-000000000001"


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setattr(Database, "open", lambda self: None)
    settings = Settings(
        database_url="postgresql://unused@localhost/unused",
        public_url="https://app.example/api",
        web_url="https://app.example",
    )
    with TestClient(create_app(settings), follow_redirects=False) as client:
        yield client


def test_every_route_needs_a_session(client: TestClient) -> None:
    assert client.get(BOOK).status_code == 401
    for kind in ("lineups", "strats", "execs"):
        assert client.get(f"{BOOK}/{kind}", params={"map": "de_mirage"}).status_code == 401
        assert client.post(f"{BOOK}/{kind}", json={}).status_code == 401
        assert client.put(f"{BOOK}/{kind}/{ELEMENT}", json={}).status_code == 401
        assert client.delete(f"{BOOK}/{kind}/{ELEMENT}").status_code == 401


def test_every_refusal_of_the_stratbook_has_its_status() -> None:
    raised = set(re.findall(r"team_refuse\('([a-z_]+)'\)", SQL))
    raised |= set(re.findall(r"review_line\([^;]*?'([a-z_]+)'\)", SQL))
    assert raised == {
        "lineup_not_found",
        "strat_not_found",
        "exec_not_found",
        "clip_not_found",
        "clip_in_use",
        "stratbook_full",
        "map_invalid",
        "title_invalid",
        "text_invalid",
        "setpos_invalid",
        "url_invalid",
        "who_invalid",
        "lineup_invalid",
    }
    assert {code: REFUSAL_STATUS[code] for code in raised} == {
        "lineup_not_found": 404,
        "strat_not_found": 404,
        "exec_not_found": 404,
        "clip_not_found": 404,
        "clip_in_use": 409,
        "stratbook_full": 409,
        "map_invalid": 422,
        "title_invalid": 422,
        "text_invalid": 422,
        "setpos_invalid": 422,
        "url_invalid": 422,
        "who_invalid": 422,
        "lineup_invalid": 422,
    }
    # Raised by the functions the stratbook's call first (`review_caller`).
    assert (REFUSAL_STATUS["team_not_found"], REFUSAL_STATUS["forbidden"]) == (404, 403)


def test_a_text_postgresql_cannot_hold_is_refused_before_it_is_sent() -> None:
    lineup = {
        "map": "de_mirage",
        "side": "T",
        "site": "A",
        "grenade": "smoke",
        "throw": "stand",
        "title": "Window",
    }
    sendable(LineupIn.model_validate(lineup))
    strat = {"map": "de_mirage", "side": "T", "kind": "default", "title": "x"}
    role = {"who": {"kind": "role", "role": "igl\x00"}, "text": "x"}
    task = {"text": "x", "lineup_id": "\x00"}
    for body in (
        LineupIn.model_validate({**lineup, "aim_text": "a\x00b"}),
        StratIn.model_validate({**strat, "tags": ["a\x00"]}),
        StratIn.model_validate({**strat, "steps": [role]}),
        ExecIn.model_validate({**strat, "site": "A", "tasks": [task]}),
    ):
        with pytest.raises(HTTPException) as refused:
            sendable(body)
        assert (refused.value.status_code, refused.value.detail) == (422, "text_invalid")
