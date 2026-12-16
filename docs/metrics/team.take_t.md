# `team.take_t`: T takes

*Generated from the metric registry by `python -m untraded.metrics.docs`: do not edit by hand. The specification is [metrics-v1.md](../metrics-v1.md).*

| Version | Kind | Unit | Better | Reads | Code |
|---|---|---|---|---|---|
| 1.0.0 | team | table | higher | `round`, `player_tick`, `grenade`, `match` | [`take_t` in `metrics/team.py`](https://github.com/untraded/untraded/blob/main/packages/untraded-py/src/untraded/metrics/team.py) |

## Definition

Rounds the team played on T, by the site it took (`key`: `A`, `B`, or `none` without a take): `cases` rounds, `hits` won. A site is taken at the first second `team.take_min_players` living Ts stand in its zone (the map's places, `untraded.zones`); once the bomb is planted, only the plant's site counts, and a plant with no such second takes its site at the plant. By `sub_key`: `early` (taken before `team.take_early_s` seconds after freeze-time end) or `late`, and `early_smoke` or `late_smoke` for those with a T smoke burst in the site's lane or in the CT spawn from `team.take_utility_before_s` before the take to `team.take_utility_after_s` after it. A map without a zone table has no rows.

## Parameters

| Parameter | Default | Meaning |
|---|---|---|
| `team.take_min_players` | 2 players | A site is taken at the first second this many living Ts stand in its zone (`untraded.zones`). |
| `team.take_early_s` | 40 s | A take is early when it happens before this many seconds after freeze-time end, late from then on. |
| `team.take_utility_before_s` | 15 s | A T smoke counts for a take when it bursts at most this long before it. |
| `team.take_utility_after_s` | 1 s | A T smoke counts for a take when it bursts at most this long after it. |

## Example

On the `premier-half` fixture: a Premier match on de_cache, rounds 11 to 15, anonymized players.

| team | key | sub_key | cases | hits |
|---|---|---|---|---|
| A | A |  | 1 | 0 |
| A | A | early | 1 | 0 |
| A | A | early_smoke | 1 | 0 |
| A | B |  | 1 | 1 |
| A | B | late | 1 | 1 |
| A | none |  | 1 | 0 |
| B | A |  | 1 | 1 |
| B | A | early | 1 | 1 |

*First 8 of 10 rows.*

## Against CS Demo Manager

No equivalent in CS Demo Manager.

## Limits

- Only maps with a zone table (`untraded.zones`): Ancient, Anubis, Cache, Dust2, Inferno, Mirage and Nuke. Checked against rounds read by hand in high-level matches: the site taken is right in 95 % of them, before or after 40 s in 92 %.
- A smoke it sees is right, but it misses some (thrown from far, a place in the wrong lane): read `_smoke` as rounds with smokes, never the others as rounds without.
- Positions are read once per second. A grenade's place is the place the game names most often for players standing nearest its burst, in the same match.
- `none` is a round without two Ts in a site and without a plant on a named site: a fake, a save, or a round lost before the take.
- A take is no later than the plant: a plant is a T on the site, even before a second T joins it. The rule checked by hand waited for the second T: on 1,284 rounds, 3 change from late to early and 2 gain a smoke.
- A plant counts even once the round was decided (the last defender killed), unlike in `team.site_t`: the Ts stand on the site.
- One side of a match (`A` started on CT, `B` on T), not a team: which side is a team's is decided when the numbers are read (3 players of its roster on the match's date, on the same side), so a team's numbers only cover the matches where that rule finds it.
- Counts, not rates: a rate over several matches adds their counts up (hits ÷ cases over all their rounds), never averages the matches' rates.
- Only rounds whose winner is known count (a last round cut by the end of the demo is left out); overtime rounds count like the others.
- Team samples are small: read every rate with its number of cases.

See also the [shared conventions](README.md#shared-conventions) of every metric.

## History

- **1.0.0**: First version (#210).
