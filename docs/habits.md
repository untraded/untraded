<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Habits

A session report compares an evening with the player's own 30 days before it (`docs/advice.md`). Measured on the testers' sessions, that comparison finds few real gaps: a session looks like its player's habits. The habits page shows those habits themselves: what the player **always** does over their last 30 days, against the players of a level. The session report recalls the costliest one above its priorities.

Computed when read, by the API (`untraded_api.habit_rules`, the rules; `untraded_api.habits`, the routes), from what the database holds: the player's own matches and the level references. Nothing is stored but the player's two settings. ADR 0013 gives the reasons.

## The window

The player's own `ready` matches of the last **30 days** (those of their list of matches: not one a team sent for itself), every mode, leaving out a match they played for fewer than 10 rounds (a quick abandon). Below **8 matches**, no habit is shown and the page says how many are missing (`matches`, `min_matches`).

## The level

The player's band is the 2,500-point Premier band of their latest Premier rating of the last 90 days. Without one, the player may pick a band by hand in their settings (`band`, a band that is published); while set, it replaces their rating. They also choose what to compare with: **their level** (default) or **the level above** (the next band published above theirs; their own when none is).

The level references are those of the session reports (`docs/advice.md`, "References"): every player of the collected Premier matches of the band, opted-out players left out, published from 20 players and 300 player-matches. They carry the 21 **quantiles** (0th, 5th, ..., 100th percentile) of the per-match values, under the same guards as `p10` and `p90` (`level_reference.quantiles`, migration 0031). Only the player's Premier matches served by Valve are compared with them (`compared_matches`): a demo someone sent can be edited, as for the references themselves.

## Duels and trades, economy and end of round

| Habit | Metric | Bad side | Cases |
|---|---|---|---|
| Deaths left untraded | `trade.traded_death_pct` | low | deaths |
| Isolated deaths | `duel.isolated_death_pct` | high | deaths |
| Far from the team | `duel.nearest_teammate_at_death` | high | deaths |
| Opens often and loses | `duel.opening_success_pct`, when `duel.opening_attempt_pct` is at least the band's median | low | opening duels |
| Peeks without the flash | `duel.dry_peek_pct` | high | peeks lost |
| Duels lost without damage | `duel.lost_without_damage_pct` | high | duels lost |
| Trades missed | `trade.kill_conversion_pct` | low | chances to trade |
| Slow trades | `trade.slow_trade_pct` | high | trade kills |
| Equipment lost at death | `eco.equipment_lost_at_death` | high | deaths |
| Clutches lost | `clutch.win_pct` | low | clutch attempts |

The player's **typical match** is the median of their per-match values over the compared matches. Its **percentile** is where it falls among the band's quantiles (linear between two of them; the middle of a run of equal ones): "your typical match is among the X % lowest matches of your level". It compares matches with matches, not a player with players: the corpus holds about 1.5 matches per player, too few for a distribution of players.

It is a habit when both hold:

1. **chance alone rarely gives it**, at most **5 %** of the time (stricter than a session's 20 %: a month is not an evening, and the page lists every habit at once). For a percentage, the bad cases pooled over the window (untraded deaths, opening duels lost...) are a binomial count at the band's median rate; one resting on fewer than **20 cases** is not tested (`too_few_cases`). For a value, a sign test: how many matches lie on the bad side of the band's median, out of those that differ from it. A percentage whose band median is 0 or 100 % (few cases a match, such as clutches) takes the sign test too: a binomial at a rate of 0 would call any bad case impossible;
2. the typical match lies **outside the band's middle half**, beyond its 25th (or 75th) percentile on the bad side.

A metric that cannot be told is listed in `not_enough` with its reason: no band (`no_band`), no reference for it, or one of another version of the metric (`no_reference`), too few matches or cases (`too_few_cases`).

## Positions

No level can say where a player should stand, so these compare the player with themself, per map and side, over every match of the window (all modes). They need at least 3 matches of the map.

- **A death spot** (`pos.recurring_death_spot`): a zone holding at least 25 % of the side's **untraded** deaths with a teammate alive (as the metric counts them), with at least 32 rounds played on the side, at least 5 deaths there, from at least 2 matches.
- **Always the same setup** (`pos.setup_diversity`): the zone distribution 20 s into the round has a diversity of at most **0.5** (normalized entropy: 0 = always the same zone, 1 = spread evenly over the zones used), over at least 32 rounds.

They have no median and no percentile, and no test of chance (`chance` is null); their `value` is the zone's share of the side's untraded deaths, or the diversity.

## Cost and evidence

Habits are sorted by **cost**, the cases they touch (`rounds`: the bad cases of a percentage, the cases of a value, the deaths in a zone or the rounds in the usual setup):
- a percentage: the bad cases beyond what the band's median rate would give (45 untraded deaths too many);
- a value: its cases times the relative gap to the band's median;
- a death spot: the deaths there beyond 25 % of the side's; a setup: the side's rounds times the gap of the diversity under 0.5.

Each habit carries up to **six rounds** of proof, most recent first: straight from the rounds where the database knows the event (untraded deaths, opening deaths, the deaths in the zone, the rounds in the usual setup), otherwise from the evidence of the player's findings on the same metric in their session reports.

## Not yet

Utility habits; `eco.kills_vs_buy` (a table metric: no level reference) and survival in lost rounds (no metric yet) are left for the economy metrics to come; late rotations; references by FACEIT level.

## Privacy

The ends of the 21 quantiles (0th and 100th percentile) are one match each: they are read to place a typical match, never sent to a client. 
Only the band's anonymous aggregates, already published, and the player's own matches are read, as the player (row-level security). A team never sees its members' habits; the settings are the player's alone, and go with their account when it is erased.
