# 0013. Habits: a player's typical match against a level, computed on read

- Status: Accepted
- Date: 2026-12-15
- Builds on: [0010](0010-reference-data-and-corpus.md)
- Implemented by: migration 0031 (`level_reference.quantiles`, `habits_setting`), `apps/api/src/untraded_api/habit_rules.py`, `habits.py`; details in `docs/habits.md`

## Context

Session reports compare an evening with the player's own 30 days before it (ADR 0010). Measured on the testers' sessions, that finds few real gaps: a session looks like its player's habits, so the habits themselves go unseen. The level references (anonymous aggregates of a Premier rating band) can show them, but the corpus holds about 1.5 matches per player: a band has a distribution of **matches**, not of players.

## Decision

- A habit compares the player's **typical match** (the median of their per-match values over 30 days) with the band's per-match values: its median, and its 21 quantiles (`level_reference.quantiles`, published under the same guards as `p10` and `p90`). The percentile says where a typical match falls among the band's matches, never among its players.
- It is a habit when chance alone rarely gives it (5 %, a binomial count of bad cases or a sign test) **and** the typical match lies outside the band's middle half. Both: a month of data makes small gaps significant, and a wide gap over few cases is noise.
- Only Premier matches served by Valve are compared with a level (as the references themselves); positions compare the player with themself, since no level says where to stand.
- **Computed when read**, by the API, from the database: about 20 matches a player, always current, no table to keep in step with recomputations and erasures. The API does not depend on the analysis library (Polars, the parser): the rules are a small pure module of the API, with their own binomial tail.

## Consequences

- The habits move as soon as a match is analysed or the references are recomputed; a report's recalled habit is the one of the moment it is read, not of the session.
- A small instance with no band published shows the position habits alone.
- If the reads grow costly, a short private cache or a table written by the worker can follow without changing the rules.
