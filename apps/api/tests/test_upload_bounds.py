# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Who the upload limits apply to (`uploads.bounds`), without a database."""

from __future__ import annotations

import dataclasses
import uuid
from typing import Any

import psycopg

from untraded_api.settings import Settings
from untraded_api.uploads import bounds

ADMIN = 76561198000000001
PLAYER = 76561198000000002
SETTINGS = Settings(
    database_url="postgresql://unused",
    public_url="http://testserver",
    web_url="http://web",
    uploads_per_day=20,
    uploads_in_flight=3,
    admins=frozenset({ADMIN}),
)


class _Account:
    """Stands for a connection that finds the user's SteamID (or no row)."""

    def __init__(self, steam_id: int | None) -> None:
        self.steam_id = steam_id

    def execute(self, *_: Any) -> _Account:
        return self

    def fetchone(self) -> tuple[int] | None:
        return None if self.steam_id is None else (self.steam_id,)


def _bounds(steam_id: int | None, settings: Settings = SETTINGS) -> tuple[int, int]:
    conn: psycopg.Connection[Any] = _Account(steam_id)  # type: ignore[assignment]
    return bounds(conn, settings, uuid.uuid4())


def test_an_admin_has_no_limits() -> None:
    assert _bounds(ADMIN) == (0, 0)


def test_a_player_has_the_settings_limits() -> None:
    assert _bounds(PLAYER) == (20, 3)


def test_the_demo_account_keeps_the_limits_even_listed_as_an_admin() -> None:
    demo = dataclasses.replace(SETTINGS, demo_steam_id=ADMIN)
    assert _bounds(ADMIN, demo) == (20, 3)


def test_an_unknown_user_keeps_the_limits() -> None:
    assert _bounds(None) == (20, 3)
