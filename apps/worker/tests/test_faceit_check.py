# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""FACEIT matches checked against FACEIT's statistics (`faceit_check`), with a fake FACEIT: no
test calls FACEIT."""

from __future__ import annotations

import dataclasses
import datetime as dt
import uuid
from typing import Any

import psycopg
import pytest

from untraded_worker import faceit_check, faceit_data
from untraded_worker.faceit_check import Parsed, Player, compare, counted
from untraded_worker.faceit_data import MapStats, MatchInfo, PlayerLine, TeamLine

STEAM = 76561198000000000
FACEIT_ID = "1-0a1b2c3d-0000-4000-8000-000000000001"


def parsed(**changes: Any) -> Parsed:
    """A 2v2 the demo shows: A won 13-7; each player 10 kills and 5 deaths."""
    players = {STEAM + i: Player("A" if i < 2 else "B", *counted(10, 0, 0, 5)) for i in range(4)}
    return Parsed(changes.get("map", "de_mirage"), {"A": 13, "B": 7}, players)


INFO = MatchInfo({f"p{i}": STEAM + i for i in range(4)})


def faceit(
    *, map_name: str = "de_mirage", scores: tuple[int, int] = (13, 7), kills: int = 10
) -> MapStats:
    return MapStats(
        1,
        map_name,
        (
            TeamLine(scores[0], (PlayerLine("p0", kills, 5), PlayerLine("p1", 10, 5))),
            TeamLine(scores[1], (PlayerLine("p2", 10, 5), PlayerLine("p3", 10, 5))),
        ),
    )


def test_a_demo_that_agrees_is_verified() -> None:
    assert compare(parsed(), INFO, faceit()) is None
    # The teams' order does not matter.
    stats = faceit()
    assert compare(parsed(), INFO, MapStats(1, stats.map, stats.teams[::-1])) is None


def test_each_disagreement_has_its_reason() -> None:
    assert compare(parsed(), INFO, faceit(map_name="de_inferno")) == "map"
    assert compare(parsed(map=None), INFO, faceit()) == "map"
    assert compare(parsed(), INFO, faceit(scores=(13, 8))) == "score"
    assert compare(parsed(), INFO, faceit(scores=(7, 13))) == "score"
    assert compare(parsed(), INFO, faceit(kills=13)) == "kills"
    missing = MatchInfo({k: v for k, v in INFO.roster.items() if k != "p3"})
    assert compare(parsed(), missing, faceit()) == "players"
    other = MatchInfo({**INFO.roster, "p3": STEAM + 9})
    assert compare(parsed(), other, faceit()) == "players"
    stats = faceit()
    mixed = MapStats(
        1,
        stats.map,
        (
            TeamLine(13, (stats.teams[0].players[0], stats.teams[1].players[0])),
            TeamLine(7, (stats.teams[0].players[1], stats.teams[1].players[1])),
        ),
    )
    assert compare(parsed(), INFO, mixed) == "players"
    deaths = MapStats(
        1,
        stats.map,
        (TeamLine(13, (PlayerLine("p0", 10, 9), stats.teams[0].players[1])), stats.teams[1]),
    )
    assert compare(parsed(), INFO, deaths) == "deaths"
    first = TeamLine(13, (PlayerLine("p0", None, 5), *stats.teams[0].players[1:]))
    unknown = MapStats(1, stats.map, (first, stats.teams[1]))
    assert compare(parsed(), INFO, unknown) == "kills"


def gaps(kills: tuple[int, ...], deaths: tuple[int, ...]) -> MapStats:
    """FACEIT's statistics of `parsed()` with each player's kills and deaths this far off."""
    lines = [PlayerLine(f"p{i}", 10 + kills[i], 5 + deaths[i]) for i in range(4)]
    return MapStats(1, "de_mirage", (TeamLine(13, tuple(lines[:2])), TeamLine(7, tuple(lines[2:]))))


def test_kills_and_deaths_may_be_a_little_off() -> None:
    # A player's gap, at most 2 kills and 3 deaths, either way.
    assert compare(parsed(), INFO, gaps((2, -2, 0, 0), (3, -3, 0, 0))) is None
    assert compare(parsed(), INFO, gaps((3, 0, 0, 0), (0, 0, 0, 0))) == "kills"
    assert compare(parsed(), INFO, gaps((0, 0, 0, 0), (0, 0, -4, 0))) == "deaths"
    # A match's gaps, at most 10 summed: 3 + 3 + 3 + 1 deaths passes, 3 + 3 + 3 + 2 does not.
    assert compare(parsed(), INFO, gaps((0, 0, 0, 0), (3, 3, -3, 1))) is None
    assert compare(parsed(), INFO, gaps((0, 0, 0, 0), (3, 3, -3, 2))) == "deaths"
    # Measured in production (16/12): one death off, the most common refusal, now verified...
    assert compare(parsed(), INFO, gaps((0, 0, 0, 0), (1, 0, 0, 0))) is None
    # ...and the matches far off stay refused: 0 kills and 11 deaths off for a player, 6 and 5.
    assert compare(parsed(), INFO, gaps((0, 0, 0, 0), (11, 0, 0, 0))) == "deaths"
    assert compare(parsed(), INFO, gaps((6, 1, 1, 1), (5, 1, 1, 0))) == "kills"
    # The map, the score, the players and their sides stay exact.
    assert compare(parsed(), INFO, faceit(scores=(13, 8))) == "score"


def test_the_kills_summed_over_a_match(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(faceit_check, "MAX_KILL_GAPS", 5)  # four players cannot reach 10
    assert compare(parsed(), INFO, gaps((2, 2, 1, 0), (0, 0, 0, 0))) is None
    assert compare(parsed(), INFO, gaps((2, 2, 2, 0), (0, 0, 0, 0))) == "kills"


def test_the_scoreboard_may_take_a_team_kill_or_a_suicide_off() -> None:
    kills, deaths = counted(enemy_kills=20, team_kills=1, self_deaths=1, deaths=15)
    assert kills == {20, 19, 18}
    assert deaths == {15, 14}
    assert counted(20, 0, 0, 15) == (frozenset({20}), frozenset({15}))


def test_the_scoreboard_may_leave_out_the_deaths_of_a_bot_taken_over() -> None:
    kills, deaths = counted(enemy_kills=20, team_kills=0, self_deaths=1, deaths=21, bot_deaths=4)
    assert kills == {20, 19}
    assert deaths == {21, 20, 17}


class FakeFaceit:
    """FACEIT for the database tests: a match's roster and statistics, ELOs by Steam ID."""

    def __init__(self, stats: list[MapStats] | None, elos: dict[int, int]) -> None:
        self._stats = stats
        self._elos = elos
        self.calls: list[tuple[str, Any]] = []
        self.limit_after: int | None = None
        self.started: dt.datetime | None = None

    def _call(self, what: str, arg: Any) -> None:
        if self.limit_after is not None and len(self.calls) >= self.limit_after:
            raise faceit_data.RateLimitedError(30)
        self.calls.append((what, arg))

    def match(self, faceit_id: str) -> MatchInfo | None:
        self._call("match", faceit_id)
        roster = {f"p{i}": STEAM + i for i in range(4)}
        return None if self._stats is None else MatchInfo(roster, self.started)

    def stats(self, faceit_id: str) -> list[MapStats] | None:
        self._call("stats", faceit_id)
        return self._stats

    def elo(self, steam_id: int) -> int | None:
        self._call("elo", steam_id)
        return self._elos.get(steam_id)


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute("TRUNCATE match, app_user, player CASCADE")
    for i in range(4):
        conn.execute(
            "INSERT INTO player (steam_id, last_name, benchmark_opt_out) VALUES (%s, 'p', %s)",
            (STEAM + i, i == 3),  # the last one opted out of the references
        )
    return conn


def faceit_match(db: psycopg.Connection[Any], *, faceit_id: str | None = FACEIT_ID) -> uuid.UUID:
    """A FACEIT 2v2 sent by a user: A won 13-7, each player killed one of the other team ten
    times (one team kill by the first) and died five times."""
    user = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') "
        "ON CONFLICT (steam_id) DO UPDATE SET display_name = 'u' RETURNING id",
        (STEAM,),
    ).fetchone()
    assert user is not None
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '3', true, false, 'test')",
        (user[0],),
    )
    row = db.execute(
        "INSERT INTO match (mode, status, map, score_a, score_b, played_at) "
        "VALUES ('faceit', 'ready', 'de_mirage', 13, 7, now() - interval '2 days') RETURNING id"
    ).fetchone()
    assert row is not None
    match_id = uuid.UUID(str(row[0]))
    external = str(uuid.uuid4())
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
        (match_id, external),
    )
    if faceit_id is not None:
        db.execute(
            "INSERT INTO upload_faceit (external_id, user_id, faceit_id) VALUES (%s, %s, %s)",
            (external, user[0], faceit_id),
        )
    for i in range(4):
        db.execute(
            "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team) "
            "VALUES (%s, %s, %s, 'p', 20)",
            (match_id, STEAM + i, "A" if i < 2 else "B"),
        )
    tick = 0
    for i in range(4):
        victim = STEAM + (i + 2) % 4  # the other team
        for _ in range(10):
            tick += 1
            db.execute(
                "INSERT INTO kill (match_id, tick, round, seq, attacker, victim, victim_bot, "
                "flash_assist, weapon, headshot, wallbang, through_smoke, attacker_blind, "
                "is_team_kill, is_suicide) "
                "VALUES (%s, %s, 1, 0, %s, %s, false, false, 'ak47', false, false, false, "
                "false, false, false)",
                (match_id, tick, STEAM + i, victim),
            )
    # Ten deaths each so far; five of them are taken back so that each player died five times.
    db.execute("DELETE FROM kill WHERE match_id = %s AND (tick - 1) %% 10 >= 5", (match_id,))
    tick += 1
    db.execute(
        "INSERT INTO kill (match_id, tick, round, seq, attacker, victim, victim_bot, "
        "flash_assist, weapon, headshot, wallbang, through_smoke, attacker_blind, "
        "is_team_kill, is_suicide) "
        "VALUES (%s, %s, 2, 0, %s, %s, false, false, 'ak47', false, false, false, false, "
        "true, false)",
        (match_id, tick, STEAM, STEAM + 1),
    )
    return match_id


def stats_of_the_match() -> list[MapStats]:
    # Each player: 5 kills of the other team (10 written, 5 taken back), 5 deaths; the first
    # killed a teammate once (the scoreboard shows 4), who died once more (6).
    lines = dict.fromkeys(range(4), (5, 5))
    lines[0], lines[1] = (4, 5), (5, 6)
    return [
        MapStats(
            1,
            "de_mirage",
            (
                TeamLine(13, tuple(PlayerLine(f"p{i}", *lines[i]) for i in (0, 1))),
                TeamLine(7, tuple(PlayerLine(f"p{i}", *lines[i]) for i in (2, 3))),
            ),
        )
    ]


@pytest.mark.db
def test_a_verified_match_gets_its_players_elo(db: psycopg.Connection[Any]) -> None:
    match_id = faceit_match(db)
    fake = FakeFaceit(stats_of_the_match(), {STEAM: 2100, STEAM + 1: 2400})
    checker = faceit_check.Checker(db, fake)  # type: ignore[arg-type]
    done = checker.run()
    assert done == {"verified": 1}  # the user's own ELO was read with the match
    assert db.execute(
        "SELECT faceit_id, verified, reason FROM faceit_match_check WHERE match_id = %s",
        (match_id,),
    ).fetchone() == (FACEIT_ID, True, None)
    elos = db.execute(
        "SELECT steam_id, faceit_elo FROM match_player WHERE match_id = %s ORDER BY steam_id",
        (match_id,),
    ).fetchall()
    # No FACEIT account for the third; the fourth opted out: FACEIT is not asked about them.
    assert elos == [(STEAM, 2100), (STEAM + 1, 2400), (STEAM + 2, None), (STEAM + 3, None)]
    asked = [arg for what, arg in fake.calls if what == "elo"]
    assert sorted(asked) == [STEAM, STEAM + 1, STEAM + 2]
    # Kept a day: a second match of the same players asks FACEIT for no ELO.
    faceit_match(db, faceit_id="1-0a1b2c3d-0000-4000-8000-000000000002")
    fake.calls.clear()
    faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    assert [what for what, _ in fake.calls] == ["match", "stats"]
    # Nothing left: nothing asked.
    fake.calls.clear()
    faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    assert fake.calls == []


@pytest.mark.db
def test_a_verified_match_takes_faceits_date(db: psycopg.Connection[Any]) -> None:
    match_id = faceit_match(db)  # its sender says two days ago
    fake = FakeFaceit(stats_of_the_match(), {})
    fake.started = dt.datetime(2026, 11, 3, 20, 15, tzinfo=dt.UTC)
    assert faceit_check.Checker(db, fake).run() == {"verified": 1}  # type: ignore[arg-type]
    played = "SELECT played_at FROM match WHERE id = %s"
    assert db.execute(played, (match_id,)).fetchone() == (fake.started,)
    # Verified again (a catch-up beside the worker): the first time stands.
    checked = "SELECT checked_at FROM faceit_match_check WHERE match_id = %s"
    first = db.execute(checked, (match_id,)).fetchone()
    faceit_check.Checker(db, fake)._record(match_id, FACEIT_ID, None)  # type: ignore[arg-type]
    assert db.execute(checked, (match_id,)).fetchone() == first
    # So it does when FACEIT fails the second time.
    faceit_check.Checker(db, fake)._record(match_id, FACEIT_ID, "not_found")  # type: ignore[arg-type]
    kept = "SELECT checked_at FROM faceit_match_check WHERE match_id = %s AND verified"
    assert db.execute(kept, (match_id,)).fetchone() == first
    # FACEIT dates a best-of by its first map: a later one keeps a date that can be its own.
    checker = faceit_check.Checker(db, fake)  # type: ignore[arg-type]
    hour = dt.timedelta(hours=1)
    assert checker._misdated(match_id, 1, fake.started - hour)
    assert not checker._misdated(match_id, 2, fake.started - hour)
    assert checker._misdated(match_id, 2, fake.started + hour)
    assert checker._misdated(match_id, 2, fake.started - 30 * hour)
    # One FACEIT does not confirm keeps the date it came with.
    other = faceit_match(db, faceit_id="1-0a1b2c3d-0000-4000-8000-000000000002")
    before = db.execute(played, (other,)).fetchone()
    wrong = FakeFaceit([dataclasses.replace(stats_of_the_match()[0], map="de_nuke")], {})
    wrong.started = fake.started
    assert faceit_check.Checker(db, wrong).run() == {"map": 1}  # type: ignore[arg-type]
    assert db.execute(played, (other,)).fetchone() == before


@pytest.mark.db
@pytest.mark.parametrize(
    ("kind", "band", "consents", "queued"),
    [
        ("none", 2000, True, 1),
        ("none", 1000, True, 0),
        ("self", 2000, True, 0),
        ("none", 2000, False, 0),
    ],
    ids=["no-reference", "band-not-published", "has-a-reference", "consent-withdrawn"],
)
def test_a_verified_match_queues_the_reports_left_without_a_reference(
    db: psycopg.Connection[Any], kind: str, band: int, consents: bool, queued: int
) -> None:
    match_id = faceit_match(db)
    if not consents:
        db.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
            "SELECT id, '3', false, false, 'test' FROM app_user WHERE steam_id = %s",
            (STEAM,),
        )
    db.execute("TRUNCATE level_reference")
    db.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('base.kills', '1.0.0', 'Kills', 'count', 'value', '{}', '') "
        "ON CONFLICT DO NOTHING"
    )
    db.execute(
        "INSERT INTO level_reference (mode, band_low, band_high, used_low, used_high, metric_id, "
        "version, basis, value, player_matches, players, rounds) "
        "VALUES ('faceit', %s, %s, %s, %s, 'base.kills', '1.0.0', 'per_round', 0.7, 300, 30, 1)",
        (band, band + 250, band, band + 250),
    )
    db.execute(
        "WITH s AS (INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds, "
        "reference_from, reference_to, reference_matches, reference_rounds, enough, params, "
        "reference_kind) VALUES (%s, now(), now(), 1, 20, current_date, current_date, 0, 0, "
        "%s, '{}', %s) RETURNING id) "
        "INSERT INTO play_session_match (session_id, match_id) SELECT id, %s FROM s",
        (STEAM, kind != "none", kind, match_id),
    )
    fake = FakeFaceit(stats_of_the_match(), {STEAM: 2100, STEAM + 1: 2400})
    faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    jobs = db.execute("SELECT payload FROM job WHERE kind = 'session'").fetchall()
    payload = {"steam_id": str(STEAM), "match_id": str(match_id), "follow": False}
    assert [p for (p,) in jobs] == [payload] * queued


LEVEL_ROWS = """
SELECT count(*) FROM match_player mp JOIN player p ON p.steam_id = mp.steam_id
WHERE mp.steam_id = %s AND mp.faceit_elo > 0 AND NOT p.benchmark_opt_out
"""
"""A player's rows the FACEIT references take, as `levels.FACEIT_ROWS` joins them."""


@pytest.mark.db
def test_a_user_out_of_the_references_keeps_their_elo(db: psycopg.Connection[Any]) -> None:
    """Out of the references, a user still gets their ELO with the match: the references leave
    them out while they stay out, and take their matches again when they come back. Only an
    erased player (opted out, no user any more) gets none, and FACEIT is not asked about them."""
    out, erased = STEAM + 1, STEAM + 3
    db.execute("UPDATE player SET benchmark_opt_out = true WHERE steam_id = %s", (out,))
    db.execute("INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'out')", (out,))
    match_id = faceit_match(db)
    fake = FakeFaceit(stats_of_the_match(), {STEAM: 2100, out: 2400, erased: 1500})
    faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    elos = dict(
        db.execute(
            "SELECT steam_id, faceit_elo FROM match_player WHERE match_id = %s", (match_id,)
        ).fetchall()
    )
    assert elos == {STEAM: 2100, out: 2400, STEAM + 2: None, erased: None}
    assert erased not in [arg for what, arg in fake.calls if what == "elo"]
    assert db.execute(LEVEL_ROWS, (out,)).fetchone() == (0,)
    # Back in the references: their match counts again, with the ELO kept.
    db.execute("UPDATE player SET benchmark_opt_out = false WHERE steam_id = %s", (out,))
    assert db.execute(LEVEL_ROWS, (out,)).fetchone() == (1,)
    # A closed account (erasure under way) is erased already: nothing is read for it.
    db.execute("UPDATE player SET benchmark_opt_out = true WHERE steam_id = %s", (out,))
    db.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (out,))
    assert db.execute(
        f"SELECT {faceit_check.ERASED} FROM player p WHERE p.steam_id = %s", (out,)
    ).fetchone() == (True,)


@pytest.mark.db
def test_the_deaths_of_a_bot_taken_over_do_not_refuse_the_match(
    db: psycopg.Connection[Any],
) -> None:
    match_id = faceit_match(db)
    # The first player kills four more times: a bot the third had taken over, dying in their name.
    db.execute(
        "INSERT INTO kill (match_id, tick, round, seq, attacker, victim, victim_bot, "
        "flash_assist, weapon, headshot, wallbang, through_smoke, attacker_blind, "
        "is_team_kill, is_suicide) "
        "SELECT %s, 1000 + n, 2 + n, 0, %s, %s, true, false, 'ak47', false, false, false, false, "
        "false, false FROM generate_series(1, 4) n",
        (match_id, STEAM, STEAM + 2),
    )
    # FACEIT counts the four kills, and not the deaths.
    [stats] = stats_of_the_match()
    first, second = stats.teams
    lines = (dataclasses.replace(first.players[0], kills=8), first.players[1])
    told = dataclasses.replace(stats, teams=(dataclasses.replace(first, players=lines), second))
    fake = FakeFaceit([told], {})
    assert faceit_check.Checker(db, fake).run() == {"verified": 1}  # type: ignore[arg-type]


@pytest.mark.db
def test_a_match_that_disagrees_or_has_no_id_counts_for_no_reference(
    db: psycopg.Connection[Any],
) -> None:
    edited = faceit_match(db)
    unknown = faceit_match(db, faceit_id=None)
    stats = stats_of_the_match()
    stats[0] = MapStats(1, "de_mirage", (stats[0].teams[0], TeamLine(9, stats[0].teams[1].players)))
    fake = FakeFaceit(stats, {STEAM: 2100})
    faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    found = dict(db.execute("SELECT match_id, reason FROM faceit_match_check").fetchall())
    assert found == {edited: "score", unknown: "no_faceit_id"}
    # No ELO for a match that disagrees: only the user's own, for their band.
    assert [arg for what, arg in fake.calls if what == "elo"] == [STEAM]
    assert db.execute(
        "SELECT count(*) FROM match_player WHERE faceit_elo IS NOT NULL"
    ).fetchone() == (0,)
    # Another upload of the same demo brings its FACEIT id: it is checked again.
    user = db.execute("SELECT id FROM app_user").fetchone()
    assert user is not None
    external = str(uuid.uuid4())
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
        (unknown, external),
    )
    db.execute(
        "INSERT INTO upload_faceit (external_id, user_id, faceit_id) VALUES (%s, %s, %s)",
        (external, user[0], "1-0a1b2c3d-0000-4000-8000-000000000003"),
    )
    faceit_check.Checker(db, FakeFaceit(None, {})).run()  # type: ignore[arg-type]
    assert db.execute(
        "SELECT reason FROM faceit_match_check WHERE match_id = %s", (unknown,)
    ).fetchone() == ("not_found",)


@pytest.mark.db
def test_after_a_429_the_check_waits_then_resumes(db: psycopg.Connection[Any]) -> None:
    match_id = faceit_match(db)
    fake = FakeFaceit(stats_of_the_match(), {STEAM: 2100})
    fake.limit_after = 3  # the roster, the statistics, one ELO: then FACEIT refuses
    now = [0.0]
    task = faceit_check.Check(fake, clock=lambda: now[0])  # type: ignore[arg-type]
    task(db)
    assert task.held_until == 30
    assert db.execute("SELECT count(*) FROM faceit_match_check").fetchone() == (0,)
    assert db.execute("SELECT count(*) FROM faceit_elo").fetchone() == (1,)  # kept meanwhile
    now[0] = 10
    fake.limit_after = None
    task(db)  # still waiting
    assert db.execute("SELECT count(*) FROM faceit_match_check").fetchone() == (0,)
    now[0] = 31
    task(db)
    assert db.execute(
        "SELECT verified FROM faceit_match_check WHERE match_id = %s", (match_id,)
    ).fetchone() == (True,)
    assert [arg for what, arg in fake.calls if what == "elo"].count(STEAM) == 1


@pytest.mark.db
def test_a_match_faceit_keeps_erring_about_is_put_aside(db: psycopg.Connection[Any]) -> None:
    stuck = faceit_match(db)
    fake = FakeFaceit(stats_of_the_match(), {})

    def failing(faceit_id: str) -> list[MapStats] | None:
        raise faceit_data.UnavailableError("status 500")

    fake.stats = failing  # type: ignore[method-assign]
    now = [0.0]
    task = faceit_check.Check(fake, clock=lambda: now[0])  # type: ignore[arg-type]
    for turn in range(faceit_check.MAX_FAILURES):
        task(db)
        now[0] += faceit_check.HOLD_S + 1
        recorded = db.execute("SELECT reason FROM faceit_match_check").fetchall()
        assert recorded == ([] if turn < faceit_check.MAX_FAILURES - 1 else [("not_found",)])
    assert task.failures == {}
    assert stuck is not None


def agrees_to(db: psycopg.Connection[Any], version: str) -> None:
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "SELECT id, %s, true, false, 'test' FROM app_user",
        (version,),
    )


@pytest.mark.db
def test_faceit_is_not_asked_without_a_consent_that_says_so(
    db: psycopg.Connection[Any],
) -> None:
    match_id = faceit_match(db)
    agrees_to(db, "2")
    fake = FakeFaceit(stats_of_the_match(), {STEAM: 2100})
    # Neither their match nor their ELO, and nothing is recorded: the match waits.
    assert faceit_check.Checker(db, fake).run() == {}  # type: ignore[arg-type]
    assert fake.calls == []
    assert db.execute("SELECT count(*) FROM faceit_match_check").fetchone() == (0,)
    # The turn after they agree to the next text checks it.
    agrees_to(db, "3")
    assert faceit_check.Checker(db, fake).run() == {"verified": 1}  # type: ignore[arg-type]
    assert db.execute("SELECT match_id, verified FROM faceit_match_check").fetchall() == [
        (match_id, True)
    ]


@pytest.mark.db
def test_one_sender_whose_consent_says_so_is_enough(db: psycopg.Connection[Any]) -> None:
    match_id = faceit_match(db)
    agrees_to(db, "2")
    other = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'v') RETURNING id", (STEAM + 1,)
    ).fetchone()
    assert other is not None
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, 'club-1', true, false, 'test')",  # an instance's own text
        other,
    )
    external = str(uuid.uuid4())
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
        (match_id, external),
    )
    db.execute(
        "INSERT INTO upload_faceit (external_id, user_id, faceit_id) VALUES (%s, %s, %s)",
        (external, other[0], FACEIT_ID),
    )
    fake = FakeFaceit(stats_of_the_match(), {})
    done = faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    assert done["verified"] == 1


@pytest.mark.db
@pytest.mark.parametrize(
    ("consent", "kept"),
    [
        (None, False),
        (("2", True), False),
        (("3", False), False),
        (("3", True), True),
        (("club-1", True), True),  # an instance's own text
    ],
    ids=["none", "older-text", "withdrawn", "present-text", "own-text"],
)
def test_another_s_match_keeps_no_elo_of_a_user_outside_it_without_their_consent(
    db: psycopg.Connection[Any], consent: tuple[str, bool] | None, kept: bool
) -> None:
    match_id = faceit_match(db)  # sent by the first player
    other = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'v') RETURNING id", (STEAM + 1,)
    ).fetchone()
    assert other is not None
    if consent is not None:
        db.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
            "VALUES (%s, %s, %s, false, 'test')",
            (other[0], *consent),
        )
    fake = FakeFaceit(stats_of_the_match(), {STEAM: 2100, STEAM + 1: 2400, STEAM + 2: 1800})
    done = faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    assert done["verified"] == 1
    # The match takes it either way, as for the players without an account.
    elos = db.execute(
        "SELECT steam_id, faceit_elo FROM match_player WHERE match_id = %s "
        "AND faceit_elo IS NOT NULL ORDER BY steam_id",
        (match_id,),
    ).fetchall()
    assert elos == [(STEAM, 2100), (STEAM + 1, 2400), (STEAM + 2, 1800)]
    cached = db.execute("SELECT elo FROM faceit_elo WHERE steam_id = %s", (STEAM + 1,)).fetchall()
    assert cached == ([(2400,)] if kept else [])


@pytest.mark.db
def test_a_user_gets_their_current_elo(db: psycopg.Connection[Any]) -> None:
    faceit_match(db, faceit_id=None)
    fake = FakeFaceit(None, {STEAM: 2600})
    done = faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    assert done["users"] == 1
    assert db.execute("SELECT steam_id, elo FROM faceit_elo").fetchall() == [(STEAM, 2600)]
    # A day later only.
    assert faceit_check.Checker(db, fake).run().get("users") is None  # type: ignore[arg-type]
    db.execute("UPDATE faceit_elo SET read_at = now() - interval '25 hours'")
    assert faceit_check.Checker(db, fake).run()["users"] == 1  # type: ignore[arg-type]
    # Not once they withdraw their consent.
    db.execute("UPDATE faceit_elo SET read_at = now() - interval '25 hours'")
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "SELECT id, '3', false, false, 'test' FROM app_user"
    )
    assert faceit_check.Checker(db, fake).run().get("users") is None  # type: ignore[arg-type]
    # The cache forgets what is old.
    db.execute("UPDATE faceit_elo SET read_at = %s", (dt.datetime.now(dt.UTC) - dt.timedelta(9),))
    db.execute("UPDATE app_user SET deleted_at = now()")
    faceit_check.Checker(db, fake).run()  # type: ignore[arg-type]
    assert db.execute("SELECT count(*) FROM faceit_elo").fetchone() == (0,)


def test_out_of_time_stops_between_calls() -> None:
    class Conn:
        def execute(self, *_: Any) -> Any:
            raise AssertionError("no database expected")

    checker = faceit_check.Checker(
        Conn(),  # type: ignore[arg-type]
        FakeFaceit(None, {}),  # type: ignore[arg-type]
        deadline=0.0,
        clock=lambda: 1.0,
    )
    with pytest.raises(faceit_check.OutOfTimeError):
        checker._in_time()


@pytest.mark.db
def test_refused_matches_are_checked_again_after_a_change_of_rules(
    db: psycopg.Connection[Any],
) -> None:
    refused = {reason: faceit_match(db) for reason in ("deaths", "kills", "score")}
    for reason, match_id in refused.items():
        db.execute(
            "INSERT INTO faceit_match_check (match_id, faceit_id, verified, reason) "
            "VALUES (%s, %s, false, %s)",
            (match_id, FACEIT_ID, reason),
        )
    with pytest.raises(ValueError, match="not a reason"):
        faceit_check.recheck(db, ["deaths", "no_faceit_id"])
    assert faceit_check.recheck(db, ["kills", "deaths"]) == 2
    # Checked again under the rules of now: those two agree, the score stays refused.
    faceit_check.Checker(db, FakeFaceit(stats_of_the_match(), {})).run()  # type: ignore[arg-type]
    found = dict(
        db.execute("SELECT match_id, coalesce(reason, 'verified') FROM faceit_match_check")
    )
    assert found == {
        refused["deaths"]: "verified",
        refused["kills"]: "verified",
        refused["score"]: "score",
    }
