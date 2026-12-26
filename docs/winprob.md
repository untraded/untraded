<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Round win probability

Untraded's open rating rests on one question: **at this moment of the round, how likely are the counter-terrorists to win it?** The model that answers it is public: its inputs, its coefficients and its scores are all in this repository (`untraded.winprob`, MIT). HLTV 3.0 and Leetify also rate players from win-probability swings, but they do not publish their tables. Ours can be checked and refitted by anyone.

## What the model sees

One sample per second of play, from the end of freeze time, seen by the counter-terrorists (`untraded.winprob.features`):

| Input | Unit |
|---|---|
| `alive_ct`, `alive_t` | players alive on each side |
| `hp_ct`, `hp_t` | health of the living, in hundreds of points |
| `armor_ct`, `armor_t` | armor of the living, in hundreds of points |
| `equip_ct`, `equip_t` | equipment value of the living, in thousands of $ |
| `kits` | living counter-terrorists with a defuse kit |
| `planted` | 1 once the bomb is down |
| `time_left` | before the plant: round time left (1:55 from freeze-time end), in tens of seconds; 0 once the bomb is down |
| `bomb_run` | once the bomb is down: seconds since the plant, in tens of seconds; 0 before |
| `ct_lost_run`, `t_run` | `bomb_run` times the counter-terrorists lost (5 less the living), and times the living terrorists: the players count more as the bomb's clock runs |
| `defuse_short` | once the bomb is down: how late the quickest living counter-terrorist is for a defuse, in tens of seconds; 0 while they can still make it, and before the plant. The time they need is the straight-line distance at 250 units/s, then 5 s with a kit or 10 s without. For a defuse under way, it is what is left of it |
| `map=<name>` | one per map, against a baseline map: the first in alphabetical order (`de_ancient` in version 1.1). A map the model has not seen counts as the baseline |

**Which samples are kept:**
- only rounds with a winner that end by elimination, the bomb's explosion, a defuse or the time running out;
- a sample is kept while the round is still open: both sides have someone alive, or only the counter-terrorists do while the bomb is down (they can still defuse);
- nothing is kept after a defuse, an explosion or the round's end;
- the target is whether the counter-terrorists win the round.

**What is left out, on purpose:**
- **Positions**: too many parameters for the data we have yet.
- **Player skill**: a 2026 study found that it does not help on newer matches ([CS2_Win_Probability_Model](https://github.com/Henry1145141919810/CS2_Win_Probability_Model)).

## The model

A **logistic regression**, small enough to be published as coefficients (`untraded.winprob.model`):

- **Fitting**: Newton's method, with an L2 penalty on standardized inputs.
- **Weights**: every round weighs the same, whatever its length (its samples share a weight of 1).
- **Common-sense signs**:
  - one more player, more health, armor, equipment or kits never lowers a side's chances;
  - neither the plant nor the time after it raises the counter-terrorists' chances (see [The plant](#the-plant));
  - a coefficient that comes out on the wrong side is dropped, and the model refitted without it.
- **Maps** shift the odds; the rest of the game's rules is shared by every map.
- **Training data**: demos of **consenting players** only, at Untraded's target level (Premier and FACEIT). **Nothing from professional demos** goes in, because their terms forbid it (ADR 0010): `untraded winprob train` leaves out every match parsed with `--mode pro`.

The published model is `packages/untraded-py/src/untraded/winprob/winprob-v1.json`. It holds:
- the coefficients;
- the means and scales of the inputs;
- what it was trained on (matches, rounds, dates, maps), with no match ids;
- the scores below.

A gradient-boosted model will be tried once the corpus reaches about 300 matches, and kept only if it beats the logistic regression on held-out matches by more than 0.01 of log loss, with an interval that excludes zero.

## How good it is

**How it is scored** (`untraded.winprob.validation`):
- the **newest matches are held out** (30 %), as the model always predicts matches played after its training;
- every score weighs each round the same;
- two baselines frame the numbers: the counter-terrorists' win rate alone, and a model that only knows how many players each side has alive;
- the scores are reported overall, before and after the plant, with a calibration table (predicted against observed, by tenths).

**Version 1.1** (trained 2026-12-26): 37 matches, 814 rounds and 57,349 samples from Premier and FACEIT demos, on 7 maps: the 30 matches of version 1.0 and 7 more of the maintainer's. The matches whose date is known were played between 2026-10-10 and 2026-10-19; 7 without a recorded date count as the oldest. The 11 newest matches (241 rounds) were held out:

| On held-out matches | AUC (higher is better) | Brier (lower is better) | Log loss (lower is better) |
|---|---|---|---|
| **The model** | **0.865** | **0.150** | **0.454** |
| Version 1.0's inputs, same matches | 0.862 | 0.151 | 0.457 |
| Players alive only | 0.829 | 0.165 | 0.489 |
| Counter-terrorist win rate only | 0.500 | 0.250 | 0.693 |
| The model, before the plant | 0.828 | 0.166 | 0.499 |
| The model, after the plant | 0.952 | 0.076 | 0.252 |

**Calibration**: when the model says 15 %, the counter-terrorists won 16 % of those rounds; the widest gap is at 30–40 % (35 % predicted, 44 % observed, on 19 rounds). The full table is in the model file (`validation.calibration`), with the same table after the plant (`validation.calibration_after_plant`).

With 37 matches the numbers move from one corpus to the next: a first fit on 10 matches scored an AUC of 0.80. The scores of a version are published here with it.

**Version 1.0** (trained 2026-10-26, 30 matches, 645 rounds, 9 matches held out) scored 0.867, 0.149 and 0.453. Its held-out matches were not the same: compare the two versions on the row above, not across tables.

The published model is then refitted on every match, held-out ones included.

### The plant

**What version 1.0 got wrong.** A plant gives the terrorists one more way to win and frees them from the round clock: it should never help the other side. In version 1.0, the players alive weighed more from the very tick of the plant (`alive_ct_planted`, `alive_t_planted`). That is true of the whole time after a plant, but the model applied it to its first second, so counter-terrorists with more players alive gained from it. It happened in **22 % of the 428 plants** of the 37 matches, and the planter was debited for it.

**What version 1.1 does instead**, with the signs of its inputs held:
- **At the plant**, only three inputs move: `planted` rises to 1, the round clock falls to 0, and `defuse_short` rises if the defuse is already out of reach. The counter-terrorists' chances can only fall, **whatever the state**. The fit left `planted` at zero: a plant costs them what the round clock was still worth, plus `defuse_short` when the defuse is out of reach. So a plant in the last seconds of the round moves the curve little.
- **After it**, with the same players and nobody defusing, time never raises the counter-terrorists' chances either. It weighs on them all the more as terrorists are alive (`t_run`). The two other terms of the bomb's clock (`bomb_run`, `ct_lost_run`) came out on the wrong side and were dropped by the fit.
- **A defuse under way** counts for what is left of it: started in time, it is in time until its end.

Tests check the first two on the published file, over every count of players and a wide range of equipment and clocks.

**What it changes out of sample**, against version 1.0's inputs fitted on the same 37 matches (every match predicted by a model fitted without it, 95 % intervals by resampling matches; above zero is better):

| | Log loss gain |
|---|---|
| Every state | +0.0020 (+0.0003 to +0.0040) |
| Once the bomb is down | +0.0119 (+0.0004 to +0.0237) |
| Before the plant | +0.0001 (−0.0008 to +0.0009) |
| The 11 newest matches, held out | +0.0030 (+0.0005 to +0.0057) |

**Does time help counter-terrorists who are ahead?** The data do not show it. With more of them alive than terrorists and nobody defusing, they won 82 % of the rounds in the first 10 seconds of the bomb (99 rounds), 79 % from 10 to 20 s (92) and 78 % from 20 to 30 s (59): −3.9 points from the first to the third, an interval from −15.2 to +7.6. A form that let their chances climb with the bomb's clock predicted no better beyond doubt (+0.0006 of log loss over the published one, from −0.0006 to +0.0018), so the published one holds them.

**Read all this with care:**
- **A defuse in time does not raise the curve as it goes**: the model knows whether it can be finished, not how far it is. The curve waits for the defuse itself, and the defuser gets the whole step. A defuse that will miss by a few hundredths of a second keeps nearly all its chances until the explosion: only the time it is short of counts against it.
- **The form was chosen on these same 37 matches: seven were tried**, some after seeing where the others went wrong. The rule for keeping each of the last three was written down before it was measured. No match stayed out of that choice, so the gain is probably a little optimistic until new matches confirm it.
- The published form is the seventh, not the best score of the seven: its log loss is 0.0004 behind the sixth's (from −0.0003 to +0.0012), which raised the chances while a defuse ran and left almost nothing to the defuser at its end.
- **The price of holding the clock**: with more counter-terrorists alive and nobody defusing, the model leans low as the bomb runs: 71 % from 20 to 30 s, where they won 78 % (−7 points, from −16 to +1).
- With more counter-terrorists alive than terrorists, the corpus has only 66 plants: too few to show the plant's effect by itself. There, its sign comes from the rules of the game, not from the data.
- **Late plants** are still read as too good for the counter-terrorists: with less than 20 s on the round clock (27 plants), the model says 54 % just after the plant and they won 37 % (+16 points, from +3 to +31). One input for the last 30 seconds before a plant was tried (it is one of the seven): it gained nothing (0.0000, from −0.0005 to +0.0004), so it was left out.
- **After the plant, between 20 and 50 %**, the held-out rounds went less often to the counter-terrorists than the model says (25 % predicted and 9 % observed, 34 % and 17 %, 45 % and 39 %), on 8 rounds' worth of samples in all. Over the 37 matches, each predicted without itself, the gap between 20 and 70 % leans the same way but is within chance (+3 points, from −2 to +9).

## Model 2 (in progress)

Model 2 adds candidate inputs to model 1's. **Each family joins only if it earns its place on the corpus**, so the model grows with the data instead of overfitting it.

| Family | Inputs (per side unless noted) |
|---|---|
| `defuse_race` | `defuse_margin`: once the bomb is down, bomb time left minus the time the quickest living counter-terrorist needs to reach it (straight-line distance at 250 units/s) and defuse it (5 s with a kit, 10 s without), clipped to ±20 s, in tens of seconds; 0 before the plant |
| `clock_bends` | `time_left_over_30s`, `time_left_over_60s`: `max(0, time_left − bend)`, so the clock's weight can change through the round |
| `weapons` | AWPs, rifles and other primaries carried by the living (`awp_*`, `rifles_*`, `smgs_*`) |
| `grenades` | smokes, flashes, molotovs and HE grenades carried by the living (`smokes_*`, `flashes_*`, `fires_*`, `hes_*`) |

The counts come from each player's last inventory change (`inventory_change`). Weapons, grenades and the defuse race have common-sense signs, like model 1's inputs.

**How a family earns its place** (`untraded.winprob.validation.select_features`):
- **Cross-fitting**: every match is predicted by a model fitted without it (5 groups of matches, assigned by a hash of the match id).
- **Forward selection**: at each step, the family that lowers the cross-fitted log loss most joins, if the 95 % interval of its gain is above zero. The interval comes from resampling **matches** (1,000 draws), because the states of one match are not independent. The selection stops when no family qualifies.
- **No leak into the scores**: for the held-out scores, the families are chosen on the training matches alone. The published model's choice is then made on every match, and each step is recorded in the model file (`validation.selection`).

**Every model is now scored** on top of the table above:
- on **contested states**: as many players alive on each side, equipment within $1,500. That is where the alive count alone says nothing;
- with **Murphy's decomposition** of the Brier score: reliability (calibration), resolution, uncertainty;
- against **model 1's inputs fitted on the same matches**, with the log loss gain and its 95 % interval (bootstrap by match);
- with a **learning curve**: the held-out scores of the model fitted on the oldest 25, 50, 75 and 100 % of the training matches. Where it flattens, more matches stop paying.

`untraded.winprob.cross_fit` also serves the swing: the swings of the corpus's own matches must come from a model that did not see them, or its overfitting inflates them.

**First run, on the 30 matches of version 1.0** (2026-11-01):

| Family | Log loss gain, cross-fitted (95 % interval) | Kept |
|---|---|---|
| `defuse_race` | +0.0016 (+0.0004 to +0.0029) | yes |
| `clock_bends` | −0.0001 (−0.0005 to +0.0002) | no |
| `weapons` | −0.0048 (−0.0105 to +0.0004) | no |
| `grenades` | −0.0005 (−0.0015 to +0.0006) | no |

- On the 21 training matches alone, no family qualifies, so the held-out scores are model 1's (log loss 0.453).
- On contested states the model barely beats a coin: AUC 0.62, log loss 0.677. The CS2 literature reports the same, about 0.58 ([CS2_Win_Probability_Model](https://github.com/Henry1145141919810/CS2_Win_Probability_Model)).
- The learning curve still falls up to 16 training matches (log loss 0.473, 0.462, 0.453, 0.453 for 5, 10, 16, 21).
- Weapons and grenades are not wrong inputs: 30 matches are too few to tell them apart from the equipment value. The selection is rerun at each step of the corpus.

**Second run, on 54 matches** (2026-11-01: the 30 above, 17 from testers who opted in to research, and 7 more of the maintainer's; 1,175 rounds, 82,044 samples). The 16 newest matches (346 rounds) were held out:

| On held-out matches | AUC | Brier | Log loss |
|---|---|---|---|
| **Model 2** (model 1's inputs and the defuse race, chosen on the training matches) | **0.894** | **0.133** | **0.405** |
| Model 1's inputs, same matches | 0.894 | 0.133 | 0.405 |
| Players alive only | 0.849 | 0.154 | 0.460 |
| Model 2, contested states | 0.611 | 0.238 | 0.668 |

- The defuse race joins again (cross-fitted gain +0.0012, from +0.0004 to +0.0020). On the held-out matches it gains +0.0009 of log loss over model 1's inputs, an interval from 0.0000 to +0.0018: a small gain, at the edge of what 16 matches can show.
- The model now clearly beats the alive count alone (+0.056, from +0.034 to +0.075).
- The learning curve flattens from about 28 training matches (log loss 0.417, 0.408, 0.404, 0.405 for 10, 19, 28 and 38): for a model this size, more matches mostly serve the families that do not qualify yet.
- Weapons still lower the log loss slightly (−0.0025, from −0.0054 to +0.0005): they overlap the equipment value. A version where they replace it rather than add to it is to be tried.

Model 1 stays the published model until model 2 is trained on a larger corpus and its swings are ready. Model 2 is still built on version 1.0's inputs, where a plant can help the counter-terrorists (10 % of the plants with the defuse race): it will have to start from version 1.1's.

## Swing: crediting actions

Each event changes the state, and the model gives the probability just before and just after it. The difference is the event's **swing**, seen by the side of the player it is credited to (`untraded.winprob.swing`):

- **A kill**: the victim's side loses a player, with their health, armor, equipment and kit.
  - The swing is shared among the enemies who damaged the victim this round, **by damage dealt** (the killer has at least the last hit).
  - A **flash assist** takes 10 % of it first.
  - The **victim** is debited the same swing. A team kill debits the killer instead, and credits no one; a death to the world or a suicide debits the victim only.
  - The death of a bot is not credited: the demo gives it no state of its own.
- **The plant**: the bomb goes down with 40 seconds to go; the planter gets the swing, which is never negative ([The plant](#the-plant)).
- **The defuse**: the counter-terrorists win; the defuser gets the swing.
- When an event decides the round (the last enemy dies, the defuse), the probability after it is the result, 1 or 0.
- The time passing between events is credited to no one. Kills during freeze time are not credited.
- The plant is credited only while a counter-terrorist is alive.
- Nothing is credited once the round is decided: the victims of the bomb's explosion and the kills after the round's end.

Every parsed match keeps its swings in the derived table `swing` ([round model](round-model.md)), and the metric **`rating.swing`** adds up each player's swings per round played, in percentage points ([metrics-v1](metrics-v1.md) § 6). `untraded winprob swings <match directory>` prints them.

The 2D viewer's round replays carry the curve and the swings ([replay format](replay-format.md), version 2).

## The ledger (rating 2.0, in progress)

The swing above credits kills, plants and defuses only, so a round's credits do not add up: the plant and the defuse are credited without being debited, and the time between events goes to no one. The **ledger** (`untraded.winprob.ledger`) credits **every change** of the probability through the round, so that each round adds up exactly:

- the counter-terrorists' credits add up to their result (1 or 0) minus their chance at the start of the round, the terrorists' to the opposite, and the ten players' to zero;
- over a match, the average player's credit is therefore zero by construction, with no constant to subtract.

**What moves the probability, and who it goes to** (`Shares` holds the numbers: Leetify's published split for a kill, kept until the corpus shows a better one, see [Choosing the shares](#choosing-the-shares)):

| Change | Credited to | Debited to |
|---|---|---|
| Damage that does not kill | the attacker | the player hurt |
| A kill | 35 % to the killer, 30 % to everyone who hurt the victim this round (by damage dealt), 15 % to the enemies who flashed the victim (still blind 1.1 s or more at the kill, by the time still blind), 20 % to the teammate the victim had killed within 5 s (a trade). A share with no one to take it is spread over the others | the victim |
| The plant | 50 % to the planter, the rest to the other living terrorists | the living counter-terrorists |
| The defuse | 70 % to the defuser, the rest to the other living counter-terrorists | the living terrorists |
| The time between events ("hold": the clock, movement, pickups) and the end of the round (time running out, the explosion) | the living players of the side that gains | the living players of the other side |
| Team damage, team kills | — | their author (the other side's gain goes to its living players) |
| Damage from the world, a suicide | — | the victim |

**How a state is read**: the last `player_tick` sample before the event, with the events between that sample and the event applied (a kill marks the victim dead, damage sets their health and armor). Two events a tick apart do not share a state. Once an event decides the round (the last enemy dies, the defuse), the round's ledger stops: exit frags move nothing. The kill that ends a round by elimination falls on its last tick and is credited as a kill. A round with more than 2,000 events (a crafted demo) gets no ledger, nor does one that would not add up.

**Parts**: each credit is labelled shooting, utility (grenade damage and flashes), trade, objective, hold, taken (damage and deaths suffered) or team. A player's parts add up to their credit.

**Computed at once for the whole match**: every state of the match goes through the model in one call, about 0.15 s a match.

**First check, on 54 matches** (518 player-matches of 12 rounds or more, model 1.0):

| | Ledger | Swing (above) |
|---|---|---|
| Split-half reliability within a match (odd against even rounds, Spearman-Brown) | 0.31 | 0.29 |
| Correlation with HLTV 1.0 | 0.82 | 0.77 |
| Average credit per round | 0.01 points | 0.40 points |

A single match is a noisy measure for both: the rating 2.0 will steady it with the match's box score and shrink it towards the average over few rounds. `untraded winprob ledger <match directory>` prints each player's credit per round and its parts. The ledger does not feed the rating yet: `rating.untraded` still reads the swing above.

### Choosing the shares

The shares cannot change what a side earns in a round (the ledger adds up to its result), only how it is split between teammates. So they are judged on each player's credit **relative to their team**: every round, the player's credit minus their side's average (`untraded.winprob.shares`).

- **Criterion**: the split-half reliability of that relative credit within each match (odd against even rounds, over every player-match of 12 rounds or more, Spearman-Brown). A split that credits the right players holds from one half of a match to the other; a split that credits at random does not.
- **Also reported**: the share of the variance of a player's relative credit per match that is the player's (ICC(1), players with 3 matches or more). Few players recur in matchmaking, so it is not optimized.
- **Search**: one share at a time (the kill's damage, flash and trade shares, the killer taking the rest but never less than 10 %; the plant's and the defuse's; the trade window), two passes, a change kept only if it gains more than 0.005.
- **Out of sample**: the search is run on half the matches (split by a hash of the match id) and scored on the other half, both ways, with the gain's 95 % interval (bootstrap by match). **New shares are published only if that interval is above zero on both halves**; a gain that does not hold out of sample is noise. The halves validate the search; the shares published are then those it picks on every match.
- **Ablations**: the events only (the credits labelled hold left out: a diagnostic, since the rounds no longer add up), without the trade or flash share, and with the killer taking all, each with its gain over the published shares and a 95 % interval.
- **What it cannot tell**: reliability is not validity. A split tied to a stable trait (a role, surviving) is consistent without being right. These criteria can reject a split that measures noise; whether the rating predicts what comes next is checked on the rating itself.
- **Who is on which side**: as the ledger saw the players at the round's start, so a team is the five players the ledger credits.

`untraded winprob shares <match directories> --out shares.json` runs the whole study.

**On 54 matches** (2026-11-01, model 1.0, 518 player-matches):

- The search on every match settles on no trade share (killer 55 %, damage 30 %, flash 15 %): split-half 0.324 against 0.317. Out of sample, that gain does not hold (+0.001, from −0.049 to +0.040, on one half; −0.011, from −0.029 to +0.006, on the other), so **Leetify's split stays published**. With 54 matches, the shares are not told apart: every value tried scores between 0.31 and 0.33.
- Ablations, against the published shares (split-half 0.317, ICC 0.189):

| Variant | Split-half | Gain (95 % interval) | ICC |
|---|---|---|---|
| Events only (no hold) | 0.341 | +0.024 (−0.008 to +0.061) | 0.190 |
| Without the trade share | 0.324 | +0.008 (−0.010 to +0.024) | 0.185 |
| Without the flash share | 0.320 | +0.003 (−0.004 to +0.010) | 0.184 |
| The killer takes all | 0.326 | +0.009 (−0.022 to +0.037) | 0.172 |

  No variant is better beyond doubt. The hold comes closest: it shares the clock evenly between the living, which measures survival more than skill within one match. Whether it stays in the rating is decided with the rating itself, on how well it predicts the next matches.
- A player's relative credit on one match is a rough measure (split-half about 0.3): the rating will steady it with the match's box score and over several matches.

## The Untraded Rating 2.0

Version 2.0 gives **two numbers on one scale**, where 1.00 is the average player of a match (`untraded.winprob.rating2`, `rating-v2.json`): the metrics `rating.untraded` and `rating.untraded_level`.

**Why two numbers.** Over one match, the ledger's credit is noisy: on 54 matches, a player's K-D on half the rounds predicts their credit on the other half (correlation 0.25) better than their credit does (0.20). A rating can answer two questions, and one number cannot answer both well:

| | Match rating | Level |
|---|---|---|
| Question | What were the player's actions worth in this match? | What is the player worth? |
| Formula | `1 + credit / s` | `1 + level / s`, `level = box + n / (n + k) · (credit − box)` |
| Built on | the ledger, as it happened | a box score calibrated on the ledger, corrected by the ledger as rounds add up |
| Reads like | Leetify's rating | basketball's BPM |

- **Credit**: the ledger's credit per round, in percentage points, **without the hold** (the clock and the round's end; recentred so that each round's players still average zero). With the hold, the level predicts HLTV 1.0 on the other half less well (0.342 against 0.344), and HLTV 1.0 is the only target the two versions share; the hold stays in the ledger and the 2D viewer but not in the rating.
- **s = 15.00** points of credit per round for 1.00 (15.31 with the model 1.0, see [The scale of version 2.1](#the-scale-of-version-21)), so that the **match rating** spreads over the corpus's player-matches as HLTV 1.0 does: a 1.20 match rating reads as at HLTV. The level uses the same unit, so it reads as the match rating to expect: it is closer to 1.00, as an estimate should be (a 1.40 match can come with a 1.10 level).
- **Margin** of the match rating: 1.96 × the standard deviation of the player's credit per round ÷ √rounds ÷ s (none under 2 rounds; teammates' rounds are treated as independent).
- **Box**: a ridge regression of the credit on **kills, deaths and damage per round**, fitted on one half of each match (odd or even rounds) against the credit of the **other** half, so it predicts what a player's actions are worth in rounds it has not seen. The penalty (100) is chosen by squared error with matches held out. Standardized coefficients: kills +0.47, deaths −0.81, damage +0.82. With 12 statistics (KAST, openings, trades, utility, multi-kills, survival…) it overfits: 0.22 out of sample against 0.26 in sample, deaths and survival splitting one effect, kills coming out negative.
- **k**, the rounds after which the ledger weighs as much as the box, is chosen by squared error too: on halves of matches (about 12 rounds), **the box alone predicts best**, and the error falls steadily as `k` grows (56.5 at 12 rounds, 48.8 at 100, 48.45 for the box alone). The simple Bayes value `k = σ² / τ² = 88` (σ² = 461, the variance of a round's credit; τ² = 5.2, of the halves' shared residual) overstates the ledger's weight: the box and the credit come from the same rounds, so their errors are not independent. **So for now the level is the box.** How fast the ledger should take over across several matches needs players with many matches to measure; only 9 have 3 or more in the corpus.
- **Applied to a whole match**, the box reads averages over about 24 rounds while it was fitted on halves of about 12: its predictions are a little more spread than its training, which the scale absorbs.

**Validation on 54 matches** (52 have a player-match of 12 rounds or more: 518 player-matches, 1,036 halves, the box always fitted without the match): how well each number on one half of a match predicts the other half.

| On one half | Predicts the credit on the other half | Predicts HLTV 1.0 on the other half |
|---|---|---|
| **Level** (the box) | **0.255** | **0.344** |
| K-D | 0.255 | 0.339 |
| HLTV 2.0 (approx.) | 0.244 | 0.331 |
| HLTV 1.0 | 0.240 | 0.323 |
| ADR | 0.218 | 0.290 |
| **Match rating** | **0.198** | **0.240** |
| Rating 1 swing | 0.179 | 0.225 |

- The level predicts the other half better than HLTV 1.0, on HLTV 1.0 itself (+0.021, interval +0.001 to +0.039) and on the credit (+0.015, −0.005 to +0.033), and as well as K-D (+0.000 and +0.005, intervals around zero). It beats the match rating (+0.057 and +0.103).
- Neither target is neutral: the credit is the ledger's own, and HLTV 1.0 is mostly kills and deaths, so it favours K-D and the box.
- The penalty and `k` are chosen on the same halves that are scored (5 and 8 values tried): the scores are slightly optimistic.
- Split-half reliability within a match: 0.54 for the level, 0.33 for the match rating. The level's is the box's: it says the level is steadier, not that it measures value better.
- From one match to the next (ICC, 9 players with 3 matches or more, indicative only): match rating 0.15, level 0.10, HLTV 1.0 0.06, ADR 0.19.

`untraded winprob rating-fit <match directories> --version 2.0 --out rating-v2.json` fits it with and without the hold and keeps the hold only if it helps the level predict HLTV 1.0 on the other half.

### The scale of version 2.1

The model 1.1 moves every credit, so the scale has to follow. Version 2.0 was fitted on 54 matches, 17 of them from testers who opted in to research: they are not used here, so 15.31 cannot be fitted again. What can be measured is **how much the credits' spread changes on the same matches**:

- on the maintainer's 35 matches with a player-match of 12 rounds or more (349 player-matches), s is 15.90 with the published model 1.0 and 15.58 with the model 1.1: a ratio of **0.980** (0.964 to 0.998, resampling matches). Against version 1.0's inputs fitted again on the 37 matches, it is 0.991 (0.977 to 1.008), which would give 15.18: the first compares the two models players actually see;
- version 2.1 applies that ratio to version 2.0's scale: 15.31 × 0.980 = **15.00**.

**The level does not move.** The credits shrink against the box score by about the same amount (0.981), so the box is multiplied by the ratio too, and a player's level is the same number as before. The box, the shares and the validation above are still version 2.0's, measured with the model 1.0: the next fit on a larger corpus replaces them all. `rating-v2.json` records the ratio (`trained_on.rescaled`).

## The Untraded Rating

`rating.swing` is the win probability a player's actions moved per round, in percentage points. Its average is about 0, so a rating cannot be a ratio to it. The **Untraded Rating** (`rating.untraded`, beta) maps it onto a scale where **1.00 is the average player of the corpus** (`untraded.winprob.rating`):

```
rating = 1 + (swing per round − m) / k
```

- **m** is the corpus's swing per round, all rounds pooled: the average player rates 1.00.
- **k** is the swing worth 1.00 of rating, chosen so that the rating spreads over the corpus's player-matches as HLTV 1.0 does on the same matches: the gaps read about as at HLTV, though one player's two ratings can differ (they correlate at 0.76).

| Scale 1.0 (`rating-v1.json`) | |
|---|---|
| Measured on | the 30 matches of the model 1.0, 300 player-matches |
| m | 0.4446 percentage points per round |
| k | 12.8914 percentage points per round for 1.00 |
| Correlation with HLTV 1.0, 2.0 (approx.) | 0.76, 0.77 |

The rating moves with HLTV without copying it: it credits what a kill was worth in its round (a kill in a 5v5 is worth less than the last kill of a clutch), the plant and the defuse, and debits each death by what it cost.

- **Its margin** (`rating.untraded_margin`): half-width of the 95 % interval, 1.96 × the standard deviation of the player's swing per round ÷ √rounds ÷ k. Over one match it is wide; over a session it narrows.
- **Its parts** (`rating.untraded_parts`): the points from kills (the shares the player earned, by damage and flash), deaths, plants and defuses, plus the baseline 1 − m / k. They add up to the rating, so every point can be traced to the actions behind it.

`untraded winprob rating-scale <match directories> --version 1.0 --out rating-v1.json` measures the scale (pro matches are left out). A new model or a larger corpus gives a new scale, and a new version of the metric.

## Reproducing it

```bash
untraded parse <Premier demos…> --mode premier --dates-from corpus/manifest.toml --out parsed
untraded parse <FACEIT demos…> --mode faceit --dates-from corpus/manifest.toml --out parsed
untraded winprob train parsed/matches/* --version 1.1 --features plant --source valve-premier --source faceit --out winprob-v1.json
```

`--l2` (default 1.0) and `--held-out` (default 0.3) set the penalty and the share of the newest matches held out. `--features` picks the inputs: `auto` (default) selects model 2's families as above, `v1` or `v2` take version 1.0's or all of model 2's, and `plant` version 1.1's. The corpus demos are private (ADR 0010), but the commands, the code and the model's outputs are not. Anyone can refit the model on their own matches and compare.
