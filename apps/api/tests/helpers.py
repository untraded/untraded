# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Shared by the database tests of the API."""

from __future__ import annotations

from typing import Any

import psycopg

from untraded_api.deps import token_hash

AGREED = {"text_version": "1"}
"""The current version of the team's text (`Settings.team_consent_version`), agreed to."""


def agree(conn: psycopg.Connection[Any], team: object, *steam_ids: int) -> None:
    """The team's members agreed to its text, as the site writes it."""
    for steam_id in steam_ids:
        conn.execute(
            "SELECT record_team_agreement(%s, id, '1', 'test') FROM app_user WHERE steam_id = %s",
            (team, steam_id),
        )


def follow(conn: psycopg.Connection[Any], steam_id: int) -> None:
    """The collector follows this user: the matches Valve served count for them, though they
    never answered the consent question (as the owner of a self-hosted instance)."""
    conn.execute(
        "INSERT INTO ingest_source (user_id, kind) "
        "SELECT id, 'valve_bot' FROM app_user WHERE steam_id = %s",
        (steam_id,),
    )


def add_user(conn: psycopg.Connection[Any], steam_id: int) -> str:
    """A user with a personal workspace, signed in: returns the session token."""
    user = conn.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') RETURNING id", (steam_id,)
    ).fetchone()
    assert user is not None
    workspace = conn.execute(
        "INSERT INTO workspace (kind, name, slug, created_by) "
        "VALUES ('personal', 'w', %s, %s) RETURNING id",
        (f"u-{steam_id}", user[0]),
    ).fetchone()
    assert workspace is not None
    role = conn.execute(
        "INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'owner', ARRAY['*']) RETURNING id",
        (workspace[0],),
    ).fetchone()
    assert role is not None
    conn.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id) VALUES (%s, %s, %s)",
        (workspace[0], user[0], role[0]),
    )
    token = f"token-{steam_id}"
    conn.execute(
        "SELECT open_auth_session(%s, %s, interval '1 day')", (steam_id, token_hash(token))
    )
    return token
