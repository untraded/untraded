# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Drawn matches for the tests of a team's rounds: their `round` and `round_player` rows, and the
buys (`untraded.derive.buys`) and team metrics (`untraded.metrics.team`) the worker's own formulas
give them, awkward rounds included: no known winner, a plant after the round was decided or on no
named site, a player or a whole side missing, a bot's death."""

from __future__ import annotations

import random
import uuid
from typing import Any

import polars as pl
import psycopg

from untraded.derive.buys import build_team_rounds
from untraded.metrics import Dataset, compute_team
from untraded_worker.load import _copy_frame, copy_team_values, register_metrics

METRICS = ("team.buy", "team.post_plant", "team.retake", "team.site_t")
ROUND_TICKS = 6000


def _round(
    rng: random.Random, n: int, score: dict[str, int], ct_wins: float | None
) -> dict[str, Any]:
    start = n * 10_000
    end = start + rng.randint(2000, ROUND_TICKS)
    winner = rng.choice(["A", "B"]) if rng.random() > 0.05 else None
    ct = "A" if n <= 12 else "B"
    if winner and ct_wins is not None:
        winner = ct if rng.random() < ct_wins else "B" if ct == "A" else "A"
    if winner:
        score[winner] += 1
    planted = rng.random() < 0.6
    late = planted and rng.random() < 0.15
    plant = None
    if planted:
        plant = end + rng.randint(0, 200) if late else rng.randint(start + 900, end - 1)
    after = plant is not None and not late and rng.random() < 0.5
    return {
        "round": n,
        "start_tick": start,
        "freeze_end_tick": start + 800,
        "end_tick": end,
        "official_end_tick": end + 400,
        "winner_side": None if winner is None else "CT" if winner == ct else "T",
        "winner_team": winner,
        "reason": rng.choice(["elimination", "bomb_exploded", "bomb_defused", "time_ran_out"]),
        "ct_team": ct,
        "t_team": "B" if ct == "A" else "A",
        "score_a": score["A"],
        "score_b": score["B"],
        "is_overtime": False,
        "bomb_planted_tick": plant,
        "bomb_site": rng.choice(["A", "B", "A", "B", None]) if planted else None,
        "bomb_planter": None,
        # Sometimes before the recorded plant: the plant then changed nothing.
        "bomb_defused_tick": rng.randint(start + 900, end) if after else None,
        "bomb_exploded_tick": None,
    }


def add_rounds(
    db: psycopg.Connection[Any],
    match_id: str,
    sides: dict[str, list[int]],
    seed: int,
    rounds: int,
    ct_wins: float | None = None,
) -> None:
    """Draws the match's rounds and writes them with their team metrics. `ct_wins`: how often the
    CTs win a round (either team alike when not given)."""
    rng = random.Random(seed)
    score = {"A": 0, "B": 0}
    drawn = [_round(rng, n, score, ct_wins) for n in range(1, rounds + 1)]
    teams = pl.DataFrame(
        [{"steamid": s, "team": t} for t, steam_ids in sides.items() for s in steam_ids]
    )
    there: dict[tuple[int, str], list[int]] = {}
    economy = []
    for r in drawn:
        for team, steam_ids in sides.items():
            gone = rng.choice([1, len(steam_ids)]) if rng.random() < 0.15 else 0
            there[r["round"], team] = steam_ids[: len(steam_ids) - gone]
            equipment = rng.choice([300, 2500, 2500, 5500])
            economy += [
                {"round": r["round"], "steamid": s, "equip_value": equipment}
                for s in there[r["round"], team]
            ]
    round_ = pl.DataFrame(drawn, infer_schema_length=None)
    team_round = build_team_rounds(pl.DataFrame(economy), round_, teams)
    buys = {(n, t): b for n, t, b in team_round.select("round", "team", "buy_type").iter_rows()}
    players, deaths = [], []
    for r in drawn:
        opener = rng.choice(["A", "B", None])
        for team in sides:
            for k, steam_id in enumerate(there[r["round"], team]):
                dead = rng.random() < 0.6
                tick = rng.randint(r["start_tick"] + 800, r["end_tick"]) if dead else None
                if dead and r["bomb_planted_tick"] and rng.random() < 0.1:
                    tick = r["bomb_planted_tick"]  # dead on the very tick of the plant
                if dead:
                    deaths.append({"round": r["round"], "victim": steam_id, "tick": tick})
                players.append(
                    {
                        "round": r["round"],
                        "steam_id": steam_id,
                        "team": team,
                        "side": "CT" if team == r["ct_team"] else "T",
                        "kills": 0,
                        "deaths": int(dead),
                        "assists": 0,
                        "flash_assists": 0,
                        "damage": 0,
                        "survived": not dead,
                        "death_tick": tick,
                        "death_trade_delay_s": None,
                        "opening_kill": opener == team and k == 0,
                        "opening_death": opener not in (team, None) and k == 1,
                        "setup_place": None,
                        "team_won": r["winner_team"] == team,
                        "buy_type": buys[r["round"], team],
                    }
                )
        # A bot's death (no victim) is nobody's.
        deaths.append({"round": r["round"], "victim": None, "tick": r["start_tick"] + 900})
    player = pl.DataFrame(players)
    tables = {
        "match": pl.DataFrame({"match_id": ["m"], "map": ["de_train"], "tickrate": [64.0]}),
        "round": round_,
        "round_player": player.rename({"steam_id": "steamid"}),
        "death": pl.DataFrame(deaths),
        "team_round": team_round,
    }
    for table in ("round", "round_player"):
        db.execute(f"DELETE FROM {table} WHERE match_id = %s", (match_id,))
    _copy_frame(db, "round", uuid.UUID(match_id), round_.drop("t_team"))
    _copy_frame(db, "round_player", uuid.UUID(match_id), player)
    dataset = Dataset.from_matches([tables])
    register_metrics(db)
    copy_team_values(db, uuid.UUID(match_id), compute_team(dataset, METRICS))
