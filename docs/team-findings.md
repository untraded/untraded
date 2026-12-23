<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Team findings

A team's home says what to work on before the next match, and what works; the Stats page opens with the same points, for its own filters. Each point is a kind of round the team wins clearly less often, or clearly more often, than a stated comparison, and it opens on the list of those very rounds. When nothing is beyond chance, the page says so and shows nothing else.

Computed when read, by the API (`GET /teams/{slug}/findings`, `untraded_api.team_findings`), from the team metrics already kept per match (`docs/metrics`, `team.*`). Nothing is stored. The answer names no player, of the team or of its opponents; reading it takes the same permission as the stats and the round list (`matches.read`).

## What is compared, and with what

| Situation | Rounds | Compared with |
|---|---|---|
| A side of a map | the CT, or T, rounds on it | the team's own share of rounds won on that side, on its **other maps** |
| Post-plants on a site of a map | T rounds with a plant there | the team's share after its **other plants** |
| Retakes on a site of a map | CT rounds with a plant there | the team's share in its **other retakes** |
| Pistol rounds | both pistols, every map | **50 %** |
| Full buy against full buy | every map | **50 %** |

A retake is lost more often than it is won by every team, and there is no public reference for what a team should win: a fixed 50 % would call every retake a weakness. So these are compared with the team itself: where it does worse than it usually does. In a pistol round, or when both sides have a full buy, both start with the same means: two equal teams win half of them each.

Left out, as no fair comparison exists or no list can show the rounds:

- the players alive at the plant (4v3, 2v3): what they are worth depends on the numbers;
- eco and force rounds: they are bought to be lost more often;
- the T takes: which rounds they are is not kept, only how many;
- a whole map: its result is on the matches page.

## When a point is shown

1. **Enough rounds**: at least 20 rounds over at least 3 matches, and 20 other rounds to compare with. Below, the page says which situation is closest and what is missing.
2. **An interval that excludes the comparison**: Wilson's interval of the share against 50 %, Newcombe's interval of the difference between two shares otherwise.
3. **Rounds of one match look alike.** Same opponents, same evening: 24 rounds tell less than 24 independent ones. The number of rounds is divided by the spread the team's own matches show (Pearson's chi-square over its degrees of freedom, at least 1) before the interval is computed.
4. **Several situations are looked at together.** With 20 situations and an ordinary 95 % interval for each, chance alone would often show something. The intervals are widened by the Benjamini-Hochberg step: with `m` situations and `k` of them standing out, each has the level `1 - 0.05 × k / m`. The intervals written on the Stats page are those.
5. **A margin of 5 points between maps or sites.** Some maps favour a side for everybody. The interval must therefore exclude not zero but 5 points. This margin is an assumption, to be measured once references by map exist. Nothing is added to the comparisons with 50 %.
6. **Not the echo of another point.** A map where the team is weak is among the rounds its other maps are compared with, and makes them look strong; a strong one makes them look weak. So when a kind of round has points on both sides, each must still stand out once those of the other side leave its comparison: only those that do are shown. When none does, both sides say the same thing: the side that says it with fewer maps is shown, and what to work on when they are as many (a team that plays two maps, say).

Points are sorted by weight: the rounds won, or lost, beyond the comparison. The home shows three of each at most, over 90 days; the Stats page shows them all, over the period chosen.

## How often it is wrong, and what it misses

Measured on drawn teams (`season` in `apps/api/tests/test_team_findings.py`, 2,000 per cell up to 15 matches, then 1,500 and 600, six maps). A team with **nothing** to find is shown at least one point:

| Matches | Independent rounds | Matches that go well or badly (8 points) | and maps that favour a side (3 points) | Strong match effect (15 points) |
|---|---|---|---|---|
| 4 | 2.9 % | 3.2 % | 3.4 % | 4.3 % |
| 8 | 3.1 % | 2.9 % | 3.5 % | 4.8 % |
| 15 | 0.8 % | 1.7 % | 3.0 % | 3.8 % |
| 30 | 0.9 % | 1.1 % | 1.9 % | 1.9 % |
| 90 | 0.3 % | 0.5 % | 1.5 % | 0.3 % |

The price is what it misses. A team on four maps that really wins 25 points less on one side of one map, and 20 points less of its pistols:

| Matches | The side is shown | The pistols are shown |
|---|---|---|
| 15 | 8 % | 21 % |
| 30 | 23 % | 52 % |
| 60 | 54 % | 92 % |

A team that is weak in one place only (25 points less on the T side of one map), 200 draws per cell: how often a T-side strength is shown, which it does not have. Without step 6, in brackets. The step hides none of the weak sides in these draws.

| Matches | 2 maps | 3 maps | 4 maps | 3 maps, one played 7 times in 10 |
|---|---|---|---|---|
| 30 | 8 % (44 %) | 3 % (10 %) | 0 % (1 %) | 2 % (12 %) |
| 60 | 16 % (83 %) | 2 % (16 %) | 1 % (2 %) | 1 % (20 %) |
| 90 | 17 % (95 %) | 1 % (17 %) | 1 % (6 %) | 1 % (34 %) |

What remains with two maps is post-plants: when the weak map's own are not shown, nothing tells them from good ones on the other map; the step also hides the weak map's own post-plants in 7 % of the draws at 90 matches. The other way round, a team that is **strong** on one of three maps is shown a T-side weakness it does not have 13 % of the time at 90 matches (32 % without the step), 24 % when another map is played 7 times in 10; and the real strength is then shown less often (54 % instead of 78 %).

So "nothing is beyond chance" does not mean that there is nothing to work on: with few matches, only large gaps can be told from luck.

## Limits

- A point says **where** rounds are lost, not why: the rounds do.
- The team is compared with itself. A team that is weak everywhere has no weak map, and the best of its bad maps may show as a strength.
- **Two weak maps of three look like one strong map.** The team's own rounds cannot tell them apart, and the page shows the strong one: over 90 matches, a weak side is then shown 4 % of the time, against 25 % without step 6 (34 % against 42 % with two weak maps of four).
- With two maps only, nothing tells a weak side on one from a strong side on the other: the page then shows the weak one, and its strengths are to be read with care.
- The strength of the opponents is not taken into account.
