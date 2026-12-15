# 0013. Habits: a player placed among a level's players, computed on read

- Status: Accepted
- Date: 2026-12-15
- Builds on: [0010](0010-reference-data-and-corpus.md)
- Implemented by: migration 0031 (`level_reference.mean`, `within_var`, `between_var`, `variance_players`; `habits_setting`), `apps/api/src/untraded_api/habit_rules.py`, `habits.py`; details in `docs/habits.md`

## Context

Session reports compare an evening with the player's own 30 days before it (ADR 0010). Measured on the testers' sessions, that finds few real gaps: a session looks like its player's habits, so the habits themselves go unseen. The level references (anonymous aggregates of a Premier rating band) can show them.

A first version, written before this ADR was accepted, placed the player's **typical match** (the median of their matches over 30 days) among the band's **single matches** (21 per-match quantiles), and called it a habit outside the band's middle half. Measured on the local corpus, no duel, trade or economy habit ever fired: the median of 13 to 30 matches has far less spread than one match, so it always lies in the middle half of single matches. The comparison was between a player and matches, the wrong population.

## Decision

- Each band publishes a **random-effects model** of its per-match values per metric: the mean, the pooled within-player variance (from the players with at least two matches) and the between-player variance (total less within, floored at 0: the method of moments). Both variances need 30 such players, under the same guards as `p10` and `p90`.
- A player with N matches of mean x sits at Φ((x − mean) / √(between_var + within_var / N)) among the band's **players**, low on the bad side. A habit needs chance alone to give it at most 5 % of the time (a binomial count of bad cases, or a sign test) **and** a percentile of at most 25. Both: a month of data makes small gaps certain, and a wide gap over few cases is noise.
- Only Premier matches served by Valve are compared with a level (as the references themselves); positions compare the player with themself, since no level says where to stand.
- **Computed when read**, by the API, from the database: about 20 matches a player, always current, no table to keep in step with recomputations and erasures. The API does not depend on the analysis library (Polars, the parser): the rules are a small pure module of the API, and the measurement command is the API's (`untraded-api habits-report`).

## Consequences

- No point of a band's distribution is published for the habits: a variance does not single out a match or a player.
- The corpus holds about 1.5 matches per player: the between-player variance needs bands with 30 players seen twice, which small instances and thin bands lack. Those metrics are `no_reference` until then.
- The habits move as soon as a match is analysed or the references are recomputed; a report's recalled habit is the one of the moment it is read, not of the session.
- A small instance with no band published shows the position habits alone.
