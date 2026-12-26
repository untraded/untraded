# `rating.untraded_margin`: Untraded Rating margin

*Generated from the metric registry by `python -m untraded.metrics.docs`: do not edit by hand. The specification is [metrics-v1.md](../metrics-v1.md).*

| Version | Kind | Unit | Better | Reads | Code |
|---|---|---|---|---|---|
| 2.1.0 | table | table | neutral | `ledger`, `round_player` | [`untraded_margin` in `metrics/ratings.py`](https://github.com/untraded/untraded/blob/main/packages/untraded-py/src/untraded/metrics/ratings.py) |

## Definition

Half-width of the 95 % interval of `rating.untraded`: 1.96 x the standard deviation of the player's credit per round / sqrt(rounds) / s. A rating over few rounds is a rough one. Columns: `steamid`, `rounds`, `margin` (null under 2 rounds).

## Example

On the `premier-half` fixture: a Premier match on de_cache, rounds 11 to 15, anonymized players.

| player | rounds | margin |
|---|---|---|
| A1 | 5 | 0.64 |
| A2 | 5 | 1.21 |
| A3 | 5 | 1.5 |
| A4 | 5 | 1.12 |
| A5 | 5 | 0.62 |
| B1 | 5 | 2.78 |
| B2 | 5 | 0.65 |
| B3 | 5 | 1.01 |

*First 8 of 10 rows.*

## Against CS Demo Manager

No equivalent in CS Demo Manager.

## Limits

- It only counts the spread of the player's own rounds, not the model's uncertainty.
- Ratings summarize; they hide what the other metrics explain. Read them with KAST, ADR and the duels.

See also the [shared conventions](README.md#shared-conventions) of every metric.

## History

- **1.0.0**: First version, the beta of the open rating (#137).
- **2.0.0**: The margin of the rating 2.0: the spread of the ledger's credit per round.
- **2.1.0**: Follows `rating.untraded` 2.1.0.
