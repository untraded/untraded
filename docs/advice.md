<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Advice

After each session, Untraded gives up to **three priorities**. Each comes with:
- a finding against a named reference;
- the **rounds that prove it** (match, round, tick);
- an action;
- an indicator to follow.

The other rules that fired are not lost: they appear under the priorities as **other points**, with the same evidence, actions and vote. Recomputing a session keeps the votes on the findings that still fire, at the same rule version and on the same spot.

The rules are open, like the metrics: `untraded.advice` (MIT).

What the player always does over 30 days, against a level, is not a session's finding: see the habits (`docs/habits.md`). The report recalls the costliest one under its priorities.

## References

A session is compared with, in this order:

1. **the player's own 30 days** before it, once they hold at least 5 matches and 100 rounds (`untraded.reference`): the matches of the session's mode (Premier, FACEIT, ESEA, scrim) when those alone reach both minimums, else the matches of every mode;
2. else **players of the same level in the session's mode** (`level_reference`, recomputed by the worker every hour when it is idle): for a Premier session, every player of the collected Premier matches in the same Premier rating band of 2,500 points; for a FACEIT session, every player of the verified FACEIT matches in the same band of 250 FACEIT ELO (`docs/habits.md`, "FACEIT references"). The player's band is that of their rating, or their ELO, in the session's most recent match that has one. These are anonymous aggregates, computed as follows:
   - players who opted out are left out (`player.benchmark_opt_out`: a player sets it in their settings, `PUT /me/settings/references`, and erasure sets it, kept with the Steam ID until that account signs up again and chooses otherwise), from the next rebuild, in Premier and FACEIT alike;
   - a band needs at least 300 (player, match) rows and **20 distinct players**, and is widened one step on each side until it has them;
   - totals are compared per round (sum ÷ rounds), the other metrics by the median of the per-match values;
   - a match the player left in fewer than 10 rounds does not count;
   - the **spread** (`p10`, `p90`) is the 10th and 90th percentile of the per-match values (totals per round), by linear interpolation, published only for a metric with at least 300 values from at least 20 players, an effective number of players of at least 15 (20 equal contributors count 20, a few heavy ones count few) and none holding more than 10 % (so no player's own percentiles are published); infinite values are left out;
3. else nothing: the report shows the session alone and says what is missing.

**The mode.** A session has a mode when all its matches share it. One that mixes modes is compared with the player's matches of every mode, and with no level: its figures belong to neither. A FACEIT session is never compared with Premier players, nor the reverse, and ESEA and scrims have no level. `reference.modes` holds the modes of the reference's matches; when it is not the session's own mode alone, the report says so and why. A report computed before the modes were noted gives none, or Premier when it is against a level (there was no other).

**A FACEIT ELO comes after the report**: the worker reads it from FACEIT once it has checked the match, when it is idle. A session that has no reference by then is computed again, once, as the match is checked, if the band of that ELO is published then. `untraded-worker reanalyze --force` does it for the matches checked before. A match FACEIT did not confirm gives no ELO, so no level. The report names the band pooled, as the habits do, never the player's ELO.

A session computed again, even grown by a late match, keeps its id (a link to its report still works) and its votes, as below. When a match joins two sessions, the id kept is that of the one whose report was sent to the player, else of the earliest.

Each metric of the report also carries the **spread** of its reference, `reference_p10` and `reference_p90` (same unit and basis as `reference`): the range of an ordinary match, from the per-match values of the player's own matches (at least 10), or of the level's pooled rows. It is `null` when the reference is not shown or rests on too few matches. Findings do not use it. A session is about two matches and so less dispersed than one match: read its place in the band with care.

The report always names its reference ("your 14 FACEIT matches from … to …", "your 14 matches, FACEIT and Premier together", "Premier players rated 15,000–22,500, 812 player-matches", or "FACEIT players from 2,000 to 2,750 ELO").

## How a rule fires

A rule watches one metric, and the metric's direction (`better`) says what "worse" means. It fires when all three hold:

1. the session is worse than the reference by at least **`advice.min_gap_pct` = 15 %** (relative);
2. the session holds at least **`advice.min_events` = 3** events that prove it (2 for opening duels, opening conversion, clutches and the recurring spot);
3. chance alone rarely gives so many events: at the reference's rate, the probability of at least this many (`chance`) is below **`advice.max_chance` = 0.2**.

Below **`advice.strong_chance` = 0.05**, the finding is a **clear signal**: the report marks it. It says how sure the finding is, not what it costs, so it does not change the order.

The chance is exact, without a normal approximation. A total (untraded deaths per round) is a Poisson count over the session's rounds. A percentage is a binomial count of bad cases among the metric's cases. The reference is taken as exact, and a rule can name a `cluster`, events that are one decision, counted once (a flash blinding two teammates). Team flashes vary more than this model expects, so their thresholds are stricter: 0.1 and 0.02. A rule can only watch a percentage or a total that should stay low, since an average has no such test. [calibration.md](calibration.md) measures how often rules fire on noise.

The test is skipped, so a finding is never a clear signal, in three cases: pattern rules; a reference with no such events, such as 100 % over two clutches; and players of the same level, a reference this test has not been measured against (most of its values are medians of per-match values, not rates).

**The evidence is what the metric counts.** Each rule's events apply the metric's own filter and parameters (trade window, isolation radius, minimum blind…), and the tests check the counts match on every fixture.

**Pattern rules** look at the session and the days before it (the same 30-day window as the reference, in every mode whatever the mode of the reference) together, and compare nothing: for example, a zone that holds a recurring share of the player's untraded deaths (`pos.recurring_death_spot`). Such a rule fires when the session holds at least `advice.min_events` of those events. It keeps one spot per finding, the map, side and zone where most of the session's events fall, and shows the session's deaths there.

## Priorities

A finding costs the rounds it touches, weighted by those the team lost:

```
cost = rounds lost + advice.won_round_weight (0.25) × rounds won
```

The costliest come first: the first three become the priorities (ties go to the finding with more events, then to the rule id). A finding is skipped when it shares over 50 % of the smaller finding's events (match, round, tick) with a kept one: two rules on the same deaths make one priority. The skipped one stays among the other points. Events, not rounds: a finding spread over half the session's rounds would otherwise hide every other one. The open rating (planned) will replace this estimate of what a mistake costs.

Every finding is stored. Those past the third, and those skipped because they repeat a kept one, are the session's **other points**, in the same order (cost, events, rule id), folded under the priorities in the session report. Only the three priorities are followed in the next session and shown on the match page and the dashboard.

## Rules

| Rule | Watches | Evidence |
|---|---|---|
| `trade.untraded_deaths` | `trade.untraded_deaths` (lower) | deaths not traded within `trade.window_s`, with a living teammate (the last player alive has nobody to trade them) |
| `trade.isolated_deaths` | `duel.isolated_death_pct` (lower) | untraded deaths with no teammate within `isolation.radius` |
| `trade.missed_trades` | `trade.kill_conversion_pct` (higher) | trade opportunities (a teammate killed while the player was within `trade.opportunity_distance` of the killer, and saw the killer within the window) where the player did not kill that killer within the window |
| `duel.opening_deaths` | `duel.opening_success_pct` (higher) | the player's opening deaths |
| `duel.openings_lost` | `duel.opening_win_conversion_pct` (higher) | rounds lost after the player's opening kill |
| `clutch.clutches_lost` | `clutch.win_pct` (higher) | clutches lost (start of the clutch) |
| `combat.duels_without_damage` | `duel.lost_without_damage_pct` (lower) | duels lost (killed by a gun, not blind, having seen the killer within `duel.sight_s`) without hurting the killer earlier in the round |
| `util.wasted_utility` | `duel.dry_peek_pct` (lower) | peeks lost (a duel lost when, in the second before, the player had been at least `duel.peek_distance` from the death spot) with a flash still in the inventory |
| `util.team_flashes` | `util.teammates_flashed` (lower) | living teammates blinded by the player's flashes |
| `combat.rounds_without_impact` | `base.kast` (higher) | rounds outside KAST: no kill, no assist (flash assists do not count), not survived, not traded; shown at the player's death, or at the end of the round if they have none (a disconnect) |
| `trade.slow_trades` | `trade.slow_trade_pct` (lower) | trade kills that took longer than `trade.window_w3_s` |
| `util.self_flashes` | `util.self_flashed` (lower) | the player's own flash blinding them; thresholds 0.1 and 0.01 |
| `util.empty_flashes` | `util.empty_flash_pct` (lower) | flashes that blinded no living enemy |
| `util.he_team_hits` | `util.he_team_hits` (lower) | HE grenades that took health from a teammate |
| `util.unused_grenades` | `util.unused_grenade_round_pct` (lower) | rounds started with a grenade where the player threw none, shown at their death or at the end of the round; thresholds 0.05 and 0.005 |
| `pos.recurring_death_spot` | `pos.recurring_death_spot` (pattern; followed with `trade.untraded_deaths`) | the session's untraded deaths in a recurring zone |

Rules carry a semantic version: a change of trigger or evidence bumps it, as for metrics (ADR 0003). The thresholds are to be calibrated on the testers' sessions. A rule's indicator, followed in the next sessions, is the metric it watches unless stated.

## Output

A `Finding` holds:
- the rule and its version;
- the watched metric and its version;
- the session and reference values;
- the evidence: `match_id`, `round`, `tick`, `map`, `side`, plus details such as the killer, the distance or the grenades;
- rounds touched, rounds lost and cost;
- `chance` and `strong` (a clear signal);
- the i18n message key (`advice.<rule>`), the action ids and the indicator.

The clients render the text in the user's language and tone (coach or analyst).

The worker's `session` job computes the priorities right after the session report, against the same reference, and stores them for the player's personal workspace (`advice`). Each event also gets a `goto_tick`, 5 seconds before it, to open the demo there (`demo_gototick`).

## Follow-up

The next session report follows the previous session's priorities. For each one, it shows:
- its indicator then and now, coloured by the metric's direction;
- the current reference;
- a line over the last five sessions.

The report reads this from the stored sessions (`play_session_metric`); nothing is recomputed.

## Actions

Each rule names 1 to 3 actions. An action is either:
- a **drill**: Aim Botz, Yprac prefire and lineups, retake servers, counter-strafe, pop flashes…;
- an **adjustment**: stay in trade range, get information before peeking, play the man advantage, change position or timing…

Their text, in every language, is in the web app's messages (`apps/web/messages/*.json`, `actions`). A test checks that every rule and every action it names has its text, in both tones and in every language.
