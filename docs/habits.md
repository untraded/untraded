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

The player's band is the 2,500-point Premier band of their latest Premier rating of the last 90 days. Without one, the player may pick a band by hand in their settings (`band`, a band that is published); while set, it replaces their rating. They also choose what to compare with: **their level** (default) or **the level above** (the next band published above theirs; their own when none is, and then `reference_fallback` is true so the page can say so).

The level references are those of the session reports (`docs/advice.md`, "References"): every player of the collected Premier matches of the band, opted-out players left out, published from 20 players and 300 player-matches. For the habits they also carry a **random-effects model** of the per-match values (totals per round), under the same guards as `p10` and `p90` (migration 0031): their `mean`; the **within-player variance** `within_var`, the pooled variance of each player's own matches over the players of the band with at least two (`variance_players`), from **10** such players; below, or when it is 0 (every such player always has the same value), the total variance of the per-match values stands in for it, an upper bound (it holds the differences between players too), so the size of gap a habit needs is then larger, never smaller. When the total variance is 0 too (every match of the band alike), the metric cannot be told (`no_reference`); and the **between-player variance** `between_var`, the total variance less the within one, floored at 0 (method of moments), published only from **30 players** with two matches or more. The method-of-moments estimate slightly understates `between_var` when players have unequal numbers of matches (by about 5 % at most under the guards). A variance is not a point of the distribution: no value of a single player is published. Only the player's Premier matches served by Valve are compared with them (`compared_matches`): a demo someone sent can be edited, as for the references themselves.

## Duels and trades, economy and end of round

| Habit | Metric | Bad side | Cases |
|---|---|---|---|
| Deaths left untraded | `trade.traded_death_pct` | low | deaths |
| Isolated deaths | `duel.isolated_death_pct` | high | deaths |
| Far from the team | `duel.nearest_teammate_at_death` | high | deaths |
| Opens often and loses | `duel.opening_success_pct`, when the player's mean `duel.opening_attempt_pct` is at least the band's mean | low | opening duels |
| Peeks without the flash | `duel.dry_peek_pct` | high | peeks lost |
| Duels lost without damage | `duel.lost_without_damage_pct` | high | duels lost |
| Trades missed | `trade.kill_conversion_pct` | low | chances to trade |
| Slow trades | `trade.slow_trade_pct` | high | trade kills |
| Equipment lost at death | `eco.equipment_lost_at_death` | high | deaths |
| Clutches lost | `clutch.win_pct` | low | clutch attempts |

The player's `value` is the **mean** of their per-match values over the N compared matches, shown against the band's median (always).

Their **percentile** places them among the band's **players**: Φ((value − mean) / √(between_var + within_var / N)), oriented so that low is the bad side ("among the players of your level, you are in the X % lowest"). The within-player part shrinks with N: a player with few matches is placed with more of their own noise, so less far out. It needs `between_var`: without it, `percentile` is null and `percentile_reason` is `few_repeat_players` (not enough players of the band followed yet to rank anyone). The habit itself does not depend on it.

Why players and not matches: a first version placed the median of the player's matches among the band's single matches (21 quantiles). On the corpus, the median of 13 to 30 matches always fell inside the middle half of single matches, and no duel or economy habit ever fired.

It is a habit when both hold:

1. **chance alone rarely gives it**, at most **5 %** of the time (stricter than a session's 20 %: a month is not an evening, and the page lists every habit at once). For a percentage, the bad cases pooled over the window (untraded deaths, opening duels lost...) are a binomial count at the band's median rate; one resting on fewer than **20 cases** is not tested (`too_few_cases`). For a value, a sign test: how many matches lie on the bad side of the band's median, out of those that differ from it. A percentage whose band median is 0 or 100 % (few cases a match, such as clutches) takes the sign test too: a binomial at a rate of 0 would call any bad case impossible;
2. the **gap is large enough**: the player's mean lies on the bad side of the band's mean by at least **0.35 within-player standard deviation** (√within_var), and is also worse than the band's median it is shown against.

The test alone is not enough: over a month, a small gap becomes certain. The size alone is not either: over few cases, a wide gap is noise. Why not the percentile: in production, the Premier bands from 12,500 to 27,499 held 12 players seen at least twice out of 291 (15/12), far from the 30 a between-player variance needs; a habit resting on it would never fire.

A metric that cannot be told is listed in `not_enough` with its reason: no band (`no_band`), no reference for it, or one of another version of the metric (`no_reference`), too few matches or cases (`too_few_cases`).

## Positions

No level can say where a player should stand, so these compare the player with themself, per map and side, over every match of the window (all modes). They need at least 3 matches of the map.

- **A death spot** (`pos.recurring_death_spot`): a zone holding at least 25 % of the side's **untraded** deaths with a teammate alive (as the metric counts them), with at least 32 rounds played on the side, at least 5 deaths there, from at least 2 matches.

They have no median and no percentile, and no test of chance (`chance` is null); their `value` is the zone's share of the side's untraded deaths.

## Cost and evidence

Habits are sorted by **cost**, the cases they touch (`rounds`: the bad cases of a percentage, the cases of a value, the deaths in a zone):
- a percentage: the bad cases beyond what the band's median rate would give (45 untraded deaths too many);
- a value: its cases times the relative gap to the band's median;
- a death spot: the deaths there beyond 25 % of the side's.

Each habit carries up to **six rounds** of proof, most recent first: straight from the rounds where the database knows the event (untraded deaths, opening deaths, the deaths in the zone), otherwise from the evidence of the player's findings on the same metric in their session reports.

## Not yet

Utility habits; **always the same setup** (`pos.setup_diversity`): on the corpus, the diversity of the players with enough rounds ranged from 0.69 to 0.93 (normalized entropy stays high even when one zone dominates), so a threshold needs research first; `eco.kills_vs_buy` (a table metric: no level reference) and survival in lost rounds (no metric yet) are left for the economy metrics to come; late rotations; references by FACEIT level.

## Measuring on an instance

`untraded-api habits-report` prints, as JSON, anonymous aggregates of every real user's habits now: how many players have enough matches, habits per player, how often each habit fires, which never do, and what could not be told and why. No Steam ID, name or user id. Read only.

## Privacy

Only the band's anonymous aggregates, already published, and the player's own matches are read, as the player (row-level security). A team never sees its members' habits; the settings are the player's alone, and go with their account when it is erased.
