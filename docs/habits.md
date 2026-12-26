<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Habits

A session report compares an evening with the player's own 30 days before it (`docs/advice.md`). Measured on the testers' sessions, that comparison finds few real gaps: a session looks like its player's habits. The habits page shows those habits themselves: what the player **always** does over their last 30 days, against the players of a level. The session report recalls the costliest one under its priorities.

Computed when read, by the API (`untraded_api.habit_rules`, the rules; `untraded_api.habits`, the routes), from what the database holds: the player's own matches and the level references. Nothing is stored but the player's settings. ADR 0013 gives the reasons; ADR 0014 adds FACEIT.

## The window

The player's own `ready` matches of the last **30 days** (those of their list of matches: not one a team sent for itself), every mode, leaving out a match they played for fewer than 10 rounds (a quick abandon). Below **8 matches**, no habit is shown and the page says how many are missing (`matches`, `min_matches`).

## The mode

The comparison with a level is made in one mode (`mode`): **Premier** (Premier matches served by Valve, by Premier rating) or **FACEIT** (FACEIT matches confirmed by FACEIT's statistics, by FACEIT ELO). By default (`auto`), the mode where the player has more matches a reference counts in the window (`modes`), FACEIT on a tie; with none in either, the mode they played more, so the page can say why nothing is compared (null when they played neither). The player may force one in their settings (`mode`), and the page may ask for one (`?mode=`). Positions are not concerned: they use every match.

## The level

In Premier, the player's band is the 2,500-point Premier band of their latest Premier rating of the last 90 days. In FACEIT, it is the 250-ELO band of their FACEIT ELO: the one the worker read from FACEIT in the last 7 days (it reads that of every user who played a FACEIT match in the last 30 days, once a day), else the one they had in their latest verified FACEIT match (`band.unit` is `rating` or `elo`; `band.source` `premier`, `faceit` or `manual`). Without one, the player may pick a band by hand in their settings, one per mode (`band` for Premier, `faceit_band` for FACEIT, a band that is published); while set, it replaces their rating or ELO. They also choose what to compare with: **their level** (default) or **the level above** (the next band published above theirs; their own when none is, and then `reference_fallback` is true so the page can say so).

The level references are those of the session reports (`docs/advice.md`, "References"), which compare a session in its own mode. In Premier: every player of the collected Premier matches of the band, opted-out players left out, published from 20 players and 300 player-matches. For the habits they also carry a **random-effects model** of the per-match values (totals per round), under the same guards as `p10` and `p90` (migration 0031): their `mean`; the **within-player variance** `within_var`, the pooled variance of each player's own matches over the players of the band with at least two (`variance_players`), from **10** such players; below, or when it is 0 (every such player always has the same value), the total variance of the per-match values stands in for it, an upper bound (it holds the differences between players too), so the size of gap a habit needs is then larger, never smaller. When the total variance is 0 too (every match of the band alike), the metric cannot be told (`no_reference`); and the **between-player variance** `between_var`, the total variance less the within one, floored at 0 (method of moments), published only from **30 players** with two matches or more. The method-of-moments estimate slightly understates `between_var` when players have unequal numbers of matches (by about 5 % at most under the guards). A variance is not a point of the distribution: no value of a single player is published. Only the player's matches the references count are compared with them (`compared_matches`, of the mode compared): a demo someone sent can be edited, as for the references themselves.

### FACEIT references

A FACEIT demo always comes from a player (a file, or the browser extension's link), so it could have been edited. FACEIT keeps its own statistics of each match: the worker (`untraded_worker.faceit_check`, with `FACEIT_API_KEY`) asks FACEIT for them and compares them with the parsed demo: the map, the ten players (by Steam ID), each team's final score, and each player's kills and deaths (as a scoreboard may count them: a team kill, a suicide, or the deaths of the bots a player took over, taken off or not). The map, the players, their sides and the score must agree exactly; kills and deaths may be a little off: at most **2 kills and 3 deaths** for a player, and **10 kills and 10 deaths** summed over the match's players (`MAX_KILL_GAP`, `MAX_DEATH_GAP`, `MAX_KILL_GAPS`, `MAX_DEATH_GAPS`). Measured in production on 16/12, an exact comparison refused 22 of 50 matches, 18 of them for one player one death apart (a disconnection, a death between rounds: FACEIT and the demo do not always count the same); an edited demo moves many counts. A match that agrees is **verified** (`faceit_match_check`); one that does not keeps the first reason found (`map`, `players`, `score`, `kills`, `deaths`; `not_found` when FACEIT does not know it, asked again daily for 60 days; `no_faceit_id` when its FACEIT id is not known: the file name is not kept, and a match sent before the id was noted has none). It stays its players' match, and counts for no reference. Each player of a verified match gets the FACEIT ELO FACEIT gives them then (`match_player.faceit_elo`): the import comes within 28 days of the match, so it is close to the ELO they played with, not exactly it (a player who climbed since is counted a little higher). An erased player (opted out of the references, and no user any more) gets none, and FACEIT is not asked about them; a user who opted out keeps theirs, which the references leave out while they stay out.

The FACEIT references (`level_reference.mode = 'faceit'`) are then computed as the Premier ones, by ELO in 250-wide bands (about a FACEIT level), from the verified matches only, under the same guards. Without `FACEIT_API_KEY` in the worker, nothing is verified. `faceit_available` says whether the instance compares FACEIT players: the API has a key, or FACEIT bands are published. When it is false, FACEIT matches count for no comparison (`modes.faceit` is 0), and when FACEIT is still compared (forced, or the mode the player played more) every metric is `faceit_unavailable`. A refusal is checked again only for `not_found` and `no_faceit_id`: a match that disagrees stays so (a best-of map noted under the wrong number included), until the rules change: `untraded-worker faceit-check --recheck kills,deaths` puts the matches refused for those reasons back among those to check. Kills and deaths are compared for the players who played at least one round (a coach is not one of FACEIT's ten).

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

A metric that cannot be told is listed in `not_enough` with its reason: no band (`no_band`), no reference for it, or one of another version of the metric (`no_reference`), too few matches or cases (`too_few_cases`), FACEIT compared on an instance without a FACEIT key (`faceit_unavailable`).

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

Utility habits; **always the same setup** (`pos.setup_diversity`): on the corpus, the diversity of the players with enough rounds ranged from 0.69 to 0.93 (normalized entropy stays high even when one zone dominates), so a threshold needs research first; `eco.kills_vs_buy` (a table metric: no level reference) and survival in lost rounds (no metric yet) are left for the economy metrics to come; late rotations.

## Measuring on an instance

`untraded-api habits-report` prints, as JSON, anonymous aggregates of every real user's habits now, measured apart in Premier and in FACEIT (`by_mode`): how many players have enough matches, how many matches each mode compares (in coarse ranges), habits per player, how often each habit fires, which never do, and what could not be told and why; the bands published per mode, and how the FACEIT matches fared against FACEIT's statistics (`faceit_checks`, per reason). No Steam ID, name, ELO or user id. Read only.

## Privacy

Only the band's anonymous aggregates, already published, and the player's own matches are read, as the player (row-level security). A team never sees its members' habits; the settings are the player's alone, and go with their account when it is erased.

The FACEIT ELO of the players of a FACEIT match, users or not, is read from FACEIT for the anonymous FACEIT references, as the Premier rating a demo holds is. A user's own ELO also picks the band their reports are compared with (`docs/advice.md`, "References"): the report keeps the bounds of the players pooled, never the ELO, only they can read it, and it goes with their account. The ELO is never shown and no route returns it: the API cannot read `match_player.faceit_elo` nor the worker's cache (`faceit_elo`), only the signed-in user's own ELO, through `my_faceit_elo()`. The cache receives nothing about a user who does not agree then to a consent text that says FACEIT is asked; an answer kept before goes 8 days after it was read. FACEIT is not asked about erased players, and their ELO goes with them; a user who opted out of the references keeps theirs, which the references leave out.
