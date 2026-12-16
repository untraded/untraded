# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The takes of a team's stats (`team.take_t`): counts and the interval of each gap, without a
database (the route itself is in test_team_stats.py)."""

from __future__ import annotations

import uuid

from untraded.zones import ZONES
from untraded_api.team_stats import GAP_MIN_ROUNDS, TAKE_MAPS, _seed, _takes

Cell = tuple[str, str]


def match(
    a_early: tuple[int, int], b_late: tuple[int, int], none: tuple[int, int]
) -> dict[Cell, tuple[int, int]]:
    """One match's rows: A taken early, B taken late (half with smokes), and no take."""
    rows: dict[Cell, tuple[int, int]] = {}
    if a_early[0]:
        rows[("A", "")] = rows[("A", "early")] = a_early
        rows[("A", "early_smoke")] = a_early
    if b_late[0]:
        rows[("B", "")] = rows[("B", "late")] = b_late
        rows[("B", "late_smoke")] = (b_late[0] // 2, b_late[1] // 2)
    if none[0]:
        rows[("none", "")] = none
    return rows


def test_the_api_knows_the_maps_with_a_zone_table() -> None:
    assert frozenset(ZONES) == TAKE_MAPS


def test_counts_add_up_over_matches_by_site_and_speed() -> None:
    out = _takes("de_dust2", [match((3, 2), (4, 1), (2, 0)), match((1, 1), (0, 0), (5, 2))], 7)
    assert (out.map, out.rounds, out.won) == ("de_dust2", 15, 6)
    assert [s.site for s in out.sites] == ["A", "B", "none"]
    a, b, none = out.sites
    assert (a.all.rounds, a.all.won, a.all.smokes, a.all.smokes_won) == (4, 3, 4, 3)
    assert a.early is not None
    assert a.late is not None
    assert (a.early.rounds, a.late.rounds, a.late.smokes) == (4, 0, 0)
    assert (b.all.rounds, b.all.won, b.all.smokes, b.all.smokes_won) == (4, 1, 2, 0)
    assert (none.all.rounds, none.all.smokes, none.early, none.late) == (7, 0, None, None)
    # Too few rounds for any interval.
    assert all(c.gap is None for s in out.sites for c in (s.all, s.early, s.late) if c)


def test_a_gap_has_an_interval_that_says_which_way_it_goes() -> None:
    # Over 12 matches, A early wins 4 of 5 rounds a match, B late 1 of 5, and no take 1 to 3 of 4
    # (as often as the rest).
    matches = [match((5, 4), (5, 1), (4, 1 + i % 3)) for i in range(12)]
    out = _takes("de_mirage", matches, _seed(uuid.UUID(int=1), None, 30, "all", "de_mirage"))
    a, b, none = out.sites
    assert a.all.gap is not None
    assert a.all.gap[0] > 0  # A wins more than the rest
    assert b.all.gap is not None
    assert b.all.gap[1] < 0  # B wins less
    assert none.all.gap is not None
    assert none.all.gap[0] < 0 < none.all.gap[1]  # no telling
    assert a.early is not None
    assert a.early.gap == a.all.gap  # the same rounds
    assert a.late is not None
    assert a.late.gap is None  # no round
    assert all(-1 <= g <= 1 for g in (*a.all.gap, *b.all.gap))
    # Under 20 rounds on one side: no interval.
    few = _takes("de_mirage", matches[:3], 1).sites[0].all
    assert few.rounds < GAP_MIN_ROUNDS
    assert few.gap is None


def test_the_same_request_gives_the_same_interval() -> None:
    matches = [match((5, i % 5), (5, (i + 2) % 5), (4, i % 3)) for i in range(15)]
    team = uuid.UUID(int=7)
    seed = _seed(team, None, 90, "scrim", "de_nuke")
    first = _takes("de_nuke", matches, seed)
    assert _takes("de_nuke", matches, seed) == first
    assert first.sites[0].all.gap is not None
    # Another filter draws other matches.
    assert _seed(team, "de_nuke", 90, "scrim", "de_nuke") != seed
