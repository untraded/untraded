# 0013. Habits: a player placed among a level's players, computed on read

- Status: Accepted
- Date: 2026-12-15
- Builds on: [0010](0010-reference-data-and-corpus.md)
- Implemented by: migration 0031 (`level_reference.mean`, `within_var`, `between_var`, `variance_players`; `habits_setting`), `apps/api/src/untraded_api/habit_rules.py`, `habits.py`; details in `docs/habits.md`

## Context

Session reports compare an evening with the player's own 30 days before it (ADR 0010). Measured on the testers' sessions, that finds few real gaps: a session looks like its player's habits, so the habits themselves go unseen. The level references (anonymous aggregates of a Premier rating band) can show them.

A first version, written before this ADR was accepted, placed the player's **typical match** (the median of their matches over 30 days) among the band's **single matches** (21 per-match quantiles), and called it a habit outside the band's middle half. Measured on the local corpus, no duel, trade or economy habit ever fired: the median of 13 to 30 matches has far less spread than one match, so it always lies in the middle half of single matches. The comparison was between a player and matches, the wrong population.

## Decision

- Each band publishes a **random-effects model** of its per-match values per metric: the mean, the pooled within-player variance (from the players with at least two matches) and the between-player variance (total less within, floored at 0: the method of moments). The within-player variance is pooled from 10 such players (else the total variance stands in), the between-player one needs 30; all under the same guards as `p10` and `p90`.
- A habit needs chance alone to give it at most 5 % of the time (a binomial count of bad cases, or a sign test) **and** a gap of at least 0.35 within-player standard deviation from the band's mean, on the bad side. Both: a month of data makes small gaps certain, and a wide gap over few cases is noise. The within-player variance is pooled from 10 players seen twice, else replaced by the total variance (an upper bound, so the rule only gets stricter).
- A player with N matches of mean x is **placed** at Φ((x − mean) / √(between_var + within_var / N)) among the band's **players**, low on the bad side, only when `between_var` is published (30 players seen twice); otherwise the percentile is null (`few_repeat_players`). The habit does not depend on it: in production on 15/12, the Premier bands from 12,500 to 27,499 held 12 such players out of 291, and a rule resting on the percentile would never fire.
- Only Premier matches served by Valve are compared with a level (as the references themselves); positions compare the player with themself, since no level says where to stand.
- **Computed when read**, by the API, from the database: about 20 matches a player, always current, no table to keep in step with recomputations and erasures. The API does not depend on the analysis library (Polars, the parser): the rules are a small pure module of the API, and the measurement command is the API's (`untraded-api habits-report`).

## Consequences

- No point of a band's distribution is published for the habits: a variance does not single out a match or a player.
- Players are not ranked until bands hold 30 players seen twice; habits are told meanwhile.
- The habits move as soon as a match is analysed or the references are recomputed; a report's recalled habit is the one of the moment it is read, not of the session.
- A small instance with no band published shows the position habits alone.
