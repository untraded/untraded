# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The mode and map filters of a list of matches: the player's own (`matches.py`) and a team's
(`team_matches.py`).

A filter only ever narrows the list it is given, which is read as the user (row-level security):
neither the page, the total nor the choices offered can tell of a match the user may not see.
"""

from __future__ import annotations

import re
import uuid
from typing import Annotated, Any, Literal

import psycopg
from fastapi import Query
from pydantic import BaseModel

MatchMode = Literal["premier", "faceit", "esea", "scrim", "pro"]
"""The database's `match_mode`, in the order the choices are offered."""
MODES: tuple[MatchMode, ...] = ("premier", "faceit", "esea", "scrim", "pro")
MAP = r"^[a-z0-9_]{1,40}$"

ModeFilter = Annotated[MatchMode | None, Query()]
MapFilter = Annotated[str | None, Query(alias="map", pattern=MAP)]


class Filtered(BaseModel):
    """What a filtered list says beside its page."""

    total: int
    """The matches that pass the filters, over all the pages."""
    modes: list[MatchMode]
    """The modes of the whole list, whatever the filters: the choices of the mode filter."""
    maps: list[str]
    """The maps of the matches of the mode asked (of all of them without one), whatever the map
    asked: the choices of the map filter, each with at least one match."""


def filtered_page(
    conn: psycopg.Connection[Any],
    matches: str,
    params: dict[str, Any],
    limit: int,
    offset: int,
    mode: MatchMode | None = None,
    map_: str | None = None,
) -> tuple[list[uuid.UUID], Filtered]:
    """The ids of a page of the matches `matches` selects (from `match m`, read with `params`),
    most recent first, with the total and the choices of the whole list.

    The list is read once, whole, before any filter: a player's or a team's matches are few and
    found by their workspace, where the filters alone would lead the planner to scan every match
    of the instance. The order is total (the id breaks ties), so the pages never overlap."""
    row = conn.execute(
        f"""
        WITH listed AS MATERIALIZED (
            SELECT m.id, m.mode::text AS mode, m.map, m.played_at, m.created_at {matches}
        ), page AS (
            SELECT id, row_number() OVER (
                       ORDER BY played_at DESC NULLS LAST, created_at DESC, id) AS place
            FROM listed
            WHERE (%(mode)s::text IS NULL OR mode = %(mode)s)
              AND (%(map)s::text IS NULL OR map = %(map)s)
            ORDER BY place LIMIT %(limit)s OFFSET %(offset)s
        )
        SELECT ARRAY(SELECT id FROM page ORDER BY place),
               ARRAY(SELECT json_build_array(mode, map, count(*)) FROM listed GROUP BY mode, map)
        """,
        {**params, "mode": mode, "map": map_, "limit": limit, "offset": offset},
    ).fetchone()
    assert row is not None
    ids, groups = row
    in_mode = [(name, count) for found, name, count in groups if mode in (None, found)]
    present = {found for found, _, _ in groups}
    return ids, Filtered(
        total=sum(count for name, count in in_mode if map_ in (None, name)),
        modes=[m for m in MODES if m in present],
        # A match not parsed yet has no map, and a map whose name the filter refuses is no choice.
        maps=sorted({name for name, _ in in_mode if name and re.fullmatch(MAP, name)}),
    )
