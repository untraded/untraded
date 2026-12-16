# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""Every adjustable parameter, with its default, unit and meaning (ADR 0007).

Metric parameters are applied when a metric is computed (`compute(..., params=...)`). Derivation
parameters are applied when the round model is built: changing one means deriving again.
Reference parameters choose the matches of the player's own reference (`untraded.reference`).
`calibrate` marks the thresholds calibrated on demos from consenting high-level players, to
measure again as the corpus grows (🎯, ADR 0010, docs/calibration.md).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from untraded.derive.buys import BuyThresholds
from untraded.derive.players import SETUP_OFFSET_S
from untraded.metrics.registry import ParamValue
from untraded.reference import MIN_MATCHES, MIN_ROUNDS, MIN_SPREAD_MATCHES, WINDOW_DAYS

Stage = Literal["metric", "derive", "reference"]


@dataclass(frozen=True)
class Parameter:
    id: str
    default: ParamValue
    unit: str
    doc: str
    calibrate: bool = False
    stage: Stage = "metric"


_BUY = BuyThresholds()

PARAMETERS: dict[str, Parameter] = {
    p.id: p
    for p in (
        Parameter(
            "trade.window_s",
            5.0,
            "s",
            "Trade window W: a death is traded when a teammate kills the killer within W "
            "seconds, both ends included (the same tick, and exactly W). 5 s is the usual "
            "convention (HLTV, CS Demo Manager); CS Demo Manager excludes exactly W.",
        ),
        Parameter(
            "trade.window_w3_s",
            3.0,
            "s",
            "Shorter trade window of the `_w3` variants, for tighter trades.",
        ),
        Parameter(
            "trade.opportunity_distance",
            1300.0,
            "units",
            "A living teammate of the victim within this straight-line distance of the killer, "
            "who saw the killer within the trade window, had a trade opportunity.",
            calibrate=True,
        ),
        Parameter(
            "isolation.radius",
            1000.0,
            "units",
            "An untraded death is isolated when the nearest living teammate is farther than this.",
            calibrate=True,
        ),
        Parameter(
            "duel.sight_s",
            2.0,
            "s",
            "A death is a duel when the victim saw the killer (the engine's spotting) at most this "
            "long before.",
        ),
        Parameter(
            "duel.peek_distance",
            64.0,
            "units",
            "A duel lost is a peek when, in the second before the death, the victim had been at "
            "least this far from where they died: a player holding an angle barely moves.",
        ),
        Parameter(
            "assist.flash_weight",
            0.5,
            "ratio",
            "Weight of a flash assist in `base.assist_score`, an assist weighing 1.",
        ),
        Parameter(
            "kast.count_flash_assist",
            False,
            "boolean",
            "Whether a flash assist alone makes a round count for KAST.",
        ),
        Parameter(
            "flash.min_blind_s",
            1.0,
            "s",
            "Minimum blind duration for a blind to count as a flash (counts only; blind times "
            "keep every blind).",
        ),
        Parameter(
            "pos.recurring_death_share",
            0.25,
            "ratio",
            "Share of the player's untraded deaths on a map and side that makes a zone recurring.",
            calibrate=True,
        ),
        Parameter(
            "pos.recurring_min_rounds",
            32,
            "rounds",
            "Rounds the player must have played on a map and side before a zone can be recurring.",
            calibrate=True,
        ),
        Parameter(
            "team.take_min_players",
            2,
            "players",
            "A site is taken at the first second this many living Ts stand in its zone "
            "(`untraded.zones`).",
        ),
        Parameter(
            "team.take_early_s",
            40,
            "s",
            "A take is early when it happens before this many seconds after freeze-time end, late "
            "from then on.",
        ),
        Parameter(
            "team.take_utility_before_s",
            15,
            "s",
            "A T smoke counts for a take when it bursts at most this long before it.",
        ),
        Parameter(
            "team.take_utility_after_s",
            1,
            "s",
            "A T smoke counts for a take when it bursts at most this long after it.",
        ),
        Parameter(
            "setup.offset_s",
            SETUP_OFFSET_S,
            "s",
            "The setup zone is read this long after freeze-time end (`pos.setup_zone_t20`).",
            stage="derive",
        ),
        Parameter(
            "buy.eco_max",
            _BUY.eco_max,
            "$",
            "A team buy is an eco at or below this average equipment value per player, at "
            "freeze-time end + 7 s.",
            calibrate=True,
            stage="derive",
        ),
        Parameter(
            "buy.full_min_ct",
            _BUY.full_min_ct,
            "$",
            "A CT buy is a full buy at or above this average equipment value per player.",
            calibrate=True,
            stage="derive",
        ),
        Parameter(
            "buy.full_min_t",
            _BUY.full_min_t,
            "$",
            "A T buy is a full buy at or above this average equipment value per player.",
            calibrate=True,
            stage="derive",
        ),
        Parameter(
            "reference.window_days",
            WINDOW_DAYS,
            "days",
            "The player's own reference covers this many days before the session, the session "
            "excluded.",
            stage="reference",
        ),
        Parameter(
            "reference.min_matches",
            MIN_MATCHES,
            "matches",
            "Below this many matches in the window, the reference is not shown.",
            stage="reference",
        ),
        Parameter(
            "reference.min_rounds",
            MIN_ROUNDS,
            "rounds",
            "Below this many rounds played in the window, the reference is not shown.",
            stage="reference",
        ),
        Parameter(
            "reference.min_spread_matches",
            MIN_SPREAD_MATCHES,
            "matches",
            "Below this many matches in the window, the spread of the reference (its 10th and "
            "90th percentiles over per-match values) is not shown.",
            stage="reference",
        ),
    )
}
