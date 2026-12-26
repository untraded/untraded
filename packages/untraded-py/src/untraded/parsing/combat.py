# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""The `damage` and `blind` tables."""

from __future__ import annotations

import logging

import polars as pl

from untraded.parsing._context import Context, side, steamid
from untraded.parsing.core import hitgroup
from untraded.parsing.schema import BLIND, DAMAGE, CanonicalError

FULL_HEALTH = 100
FULL_ARMOR = 100
MAX_ESTIMATED_HITS = 5
"""⚙ Hits per match whose damage may be estimated (see `capped_damage`). Beyond, the health of the
victims is not understood and the match is refused. None in 37 matches (about 25,000 hits)."""
MAX_BOTS = 10
"""Bots told apart in a round: a match has 10 players. Otherwise a crafted demo could ask for one
per hit, and the search among them would take minutes."""

log = logging.getLogger("untraded.parsing")


def build_damage(ctx: Context) -> pl.DataFrame:
    if "player_hurt" not in ctx.events:
        ctx.unavailable.append("damage: no player_hurt event")
        return pl.DataFrame(schema=DAMAGE)
    raw = ctx.in_rounds(ctx.event("player_hurt", player=["team_num"]))
    hurts = raw.with_row_index("order").select(
        "order",
        "tick",
        "round",
        steamid("attacker_steamid").alias("attacker"),
        steamid("user_steamid").alias("victim"),
        pl.col("weapon").fill_null(""),
        hitgroup("hitgroup").alias("hitgroup"),
        pl.col("dmg_health"),
        pl.col("dmg_armor"),
        pl.col("health").alias("health_after"),
        pl.col("armor").alias("armor_after"),
        side("attacker_team_num").alias("attacker_side"),
        side("user_team_num").alias("victim_side"),
    )
    damage = capped_damage(hurts)
    check_estimated(damage, ctx.unavailable)
    return damage.drop("order", "attacker_side", "victim_side", "estimated")


def check_estimated(damage: pl.DataFrame, notes: list[str]) -> None:
    """Counts the estimated hits in `notes` and logs them; refuses the match when there are more
    than MAX_ESTIMATED_HITS."""
    estimated = damage.filter("estimated")
    if not estimated.height:
        return
    where = ", ".join(
        f"round {number} tick {tick}"
        for number, tick in estimated.head(MAX_ESTIMATED_HITS).select("round", "tick").iter_rows()
    )
    if estimated.height > MAX_ESTIMATED_HITS:
        raise CanonicalError(
            f"damage: {estimated.height} hits do not follow from the victim's health "
            f"(at most {MAX_ESTIMATED_HITS}): {where}, ..."
        )
    log.warning("damage of %d hits estimated from dmg_health: %s", estimated.height, where)
    notes.append(f"damage: {estimated.height} hits estimated (health before the hit unknown)")


def capped_damage(hurts: pl.DataFrame) -> pl.DataFrame:
    """Adds `damage` (the health the hit removed), `estimated` and `is_team_damage`, sorted by tick.

    Health only goes down within a round and starts at 100, so the health before a hit is the
    health after the previous hit on the same victim in that round. The `health` prop at the
    event tick is not reliable for this (already updated in about a third of the hits). The
    damage is the health lost, `health before - health after`: `dmg_health` is rounded down
    while health drops by whole points, so it is often one point short (CS Demo Manager also
    counts the health lost). Without `health_after`, it falls back to `min(dmg_health, health
    before)`.

    Bots nobody controls all have a null victim: `_bots` tells them apart, or the health of one
    would be taken for the health of another.

    A hit cannot remove more than `dmg_health` + 1. When the chain says it did, the health before
    is wrong (a hit missing from the demo), and so is a health above 100, or a bot that lost less
    than `dmg_health` and survived (more bots than MAX_BOTS). The damage is then `dmg_health`, at
    most what a full health allows, and the row is `estimated`.
    """
    hurts = hurts.join(_bots(hurts), on="order", how="left")
    before = (
        pl.col("health_after")
        .shift(1)
        .over("round", "victim", "bot", order_by=["tick", "order"])
        .fill_null(FULL_HEALTH)
    )
    lost = before - pl.col("health_after")
    wrong = (
        (lost > pl.col("dmg_health") + 1).fill_null(False)
        | (lost > FULL_HEALTH).fill_null(False)
        | (before > FULL_HEALTH)
        | (
            pl.col("victim").is_null()
            & (pl.col("health_after") > 0).fill_null(False)
            & (lost < pl.col("dmg_health")).fill_null(False)
        )
    )
    return (
        hurts.with_columns(wrong.alias("estimated"))
        .with_columns(
            pl.when("estimated")
            .then(pl.min_horizontal("dmg_health", FULL_HEALTH - pl.col("health_after")))
            .when(pl.col("health_after").is_not_null())
            .then(lost)
            .otherwise(pl.min_horizontal("dmg_health", before))
            .clip(0, FULL_HEALTH)
            .alias("damage")
        )
        .with_columns(
            (
                (pl.col("attacker") != pl.col("victim"))
                & (pl.col("attacker_side") == pl.col("victim_side"))
            )
            .fill_null(False)
            .alias("is_team_damage"),
            pl.lit(None, pl.Int32).alias("grenade_id"),
        )
        .sort("tick", "order")
        .drop("bot")
    )


def _bots(hurts: pl.DataFrame) -> pl.DataFrame:
    """Numbers the bots of each round behind the hits without a victim: `order`, `bot`.

    The event names no bot (no steamid, name, side or entity), but a hit fits only some of them:

    - health before - `health_after` is `dmg_health` or one more (or less, when the hit kills);
    - armor before - `armor_after` is `dmg_armor`, exactly (unless armor was bought since).

    The most recently hit bot that fits both is taken, else a bot not hit yet, else one that fits
    by its health alone. Two bots that a killing hit both fits cannot be told apart. Beyond
    MAX_BOTS, no bot is added: the last one hit is taken when none fits.
    """
    found: list[tuple[int, int]] = []
    nameless = (
        hurts.filter(pl.col("victim").is_null())
        .sort("round", "tick", "order")
        .select("round", "order", "dmg_health", "health_after", "dmg_armor", "armor_after")
    )
    for _, hits in nameless.group_by("round", maintain_order=True):
        rows = hits.drop("round").rows()
        alone = _one_bot(rows)
        bots: dict[int, tuple[int, int | None]] = {}
        """Health and armor left, the last bot hit at the end."""
        for order, dealt, after, dealt_armor, armor in rows:
            fitting = [b for b in reversed(bots) if _fits(bots[b][0], dealt, after)]
            worn = None if armor is None or dealt_armor is None else armor + dealt_armor
            same = [b for b in fitting if bots[b][1] == worn]
            # The only bot of the round had no armor and now has a full one: it bought it.
            bought = alone and worn == FULL_ARMOR and [b for b in fitting if bots[b][1] == 0]
            full = len(bots) >= MAX_BOTS
            if same:
                bot = same[0]
            elif fitting and (bought or full or not _fits(FULL_HEALTH, dealt, after)):
                bot = fitting[0]
            elif full:
                bot = next(reversed(bots))
            else:
                bot = len(bots)
            left, _ = bots.pop(bot, (FULL_HEALTH, None))
            bots[bot] = (left if after is None else after, armor)
            found.append((order, bot))
    return pl.DataFrame(
        found, schema={"order": hurts.schema["order"], "bot": pl.Int32}, orient="row"
    )


def _one_bot(rows: list[tuple[int, int | None, int | None, int | None, int | None]]) -> bool:
    """Whether the health of a single bot explains every hit of the round."""
    health = FULL_HEALTH
    for _, dealt, after, _, _ in rows:
        if not _fits(health, dealt, after):
            return False
        health = health if after is None else after
    return True


def _fits(before: int, dealt: int | None, after: int | None) -> bool:
    if dealt is None or after is None:
        return before > 0
    lost = before - after
    return before > 0 and lost <= dealt + 1 and (after <= 0 or lost >= dealt)


def build_blind(ctx: Context) -> pl.DataFrame:
    detonations = ctx.event("flashbang_detonate")
    if "player_blind" in ctx.events:
        blinds = ctx.event("player_blind").select(
            "tick",
            steamid("user_steamid").alias("victim"),
            steamid("attacker_steamid").alias("flasher"),
            pl.col("blind_duration").alias("duration"),
            pl.lit(False).alias("from_fallback"),
        )
    elif detonations.height:
        blinds = _blinds_from_flash_duration(ctx, detonations)
    else:
        if "flashbang_detonate" not in ctx.events:
            ctx.unavailable.append("blind: no player_blind nor flashbang_detonate event")
        return pl.DataFrame(schema=BLIND)

    blinds = ctx.in_rounds(blinds)
    sides = ctx.ticks(["team_num"], blinds["tick"].to_list()).select(
        "tick", "steamid", side("team_num").alias("side")
    )
    return (
        blinds.join(
            sides.rename({"steamid": "victim", "side": "victim_side"}),
            on=["tick", "victim"],
            how="left",
        )
        .join(
            sides.rename({"steamid": "flasher", "side": "flasher_side"}),
            on=["tick", "flasher"],
            how="left",
        )
        .with_columns(
            (pl.col("victim") == pl.col("flasher")).fill_null(False).alias("is_self"),
            pl.lit(None, pl.Int32).alias("grenade_id"),
        )
        .with_columns(
            (~pl.col("is_self") & (pl.col("victim_side") == pl.col("flasher_side")))
            .fill_null(False)
            .alias("is_teammate")
        )
        .drop("victim_side", "flasher_side")
        .sort("tick", "victim")
    )


def _blinds_from_flash_duration(ctx: Context, detonations: pl.DataFrame) -> pl.DataFrame:
    """ADR 0008 fallback: `flash_duration` rises on every blinded player at the detonation tick.

    Checked against `player_blind` on a matchmaking demo: same tick and same duration for 156 of
    161 blinds; the others were already blinded by an earlier flash.
    """
    ticks = detonations["tick"].to_list()
    before = ctx.ticks(["flash_duration"], [t - 1 for t in ticks]).select(
        (pl.col("tick") + 1).alias("tick"), "steamid", pl.col("flash_duration").alias("before")
    )
    after = ctx.ticks(["flash_duration"], ticks)
    # Several flashes detonating on the same tick cannot be told apart: credit the first thrower.
    throwers = detonations.group_by("tick").agg(steamid("user_steamid").first().alias("flasher"))
    return (
        after.join(before, on=["tick", "steamid"], how="left")
        .filter(pl.col("flash_duration") > pl.col("before").fill_null(0) + 1e-3)
        .join(throwers, on="tick", how="left")
        .select(
            "tick",
            pl.col("steamid").alias("victim"),
            "flasher",
            pl.col("flash_duration").alias("duration"),
            pl.lit(True).alias("from_fallback"),
        )
    )
