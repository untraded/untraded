# Metric catalog v1 (phase 1)

*Version 1, 2026-10-13, updated 2026-10-26. This catalog is **closed** for phase 1: new metrics go to v2. Entries added since: `base.assist_score` (settled with the CS Demo Manager comparison), then the open rating: `rating.swing`, `rating.untraded`, `rating.untraded_level`, `rating.untraded_margin` and `rating.untraded_parts`. Each entry is a registered metric (`packages/untraded-py/src/untraded/metrics/`, 90 in all: 79 values and 11 tables) with a generated documentation page ([metrics/](metrics/README.md)), which also gives its version and history.*

**Legend**
- **ID**: stable registry identifier. It never changes, even when the formula's version does.
- **CSDM**: ✅ cross-checked against CS Demo Manager in phase 1; ≈ comparable with a known definition difference; — no equivalent.
- **⚙** adjustable parameter with its default. **🎯** v0 threshold, to calibrate on demos from consenting high-level players ([ADR 0010](adr/0010-reference-data-and-corpus.md)).

---

## 0. Common conventions

| Topic | Rule |
|---|---|
| Tickrate | Computed from each demo (64 in every demo seen so far), **never assumed**: the header does not carry it ([ADR 0008](adr/0008-rounds-from-game-state.md)). All durations are converted from ticks to seconds. |
| Rounds played | Rounds where the player was connected and on a team at freeze-time end. Warmup, knife rounds and cancelled or replayed rounds are excluded. |
| Side | The player's team side at round start. Every metric exists overall, **CT** and **T**. |
| Kills | Enemy kills only. Team kills and suicides are counted separately (`base.team_kills`, `base.suicides`). |
| Deaths | All deaths: by an enemy, a teammate, suicide, fall damage or the bomb. |
| Damage | **Capped** damage, i.e. health actually removed: `min(dmg_health, victim health before the hit)`. Only damage to enemies counts unless stated otherwise. |
| Distances | 3D Euclidean distance between positions, in Hammer units (a player is about 72 u tall). Navmesh path distance comes in v2. |
| Zones | The player's `last_place_name`, i.e. the engine navmesh place name (e.g. `BombsiteA`, `Connector`). Mapping to community callouts comes in v2. |
| Multi-match averages | Per-round metrics are recomputed over all rounds, never as an average of per-match averages. |
| Bots | A dead player who takes over a bot of their team gets the bot's kills and damage, as on the in-game scoreboard. The death of a bot, controlled or not, is nobody's death, and an assist on the death of an uncontrolled bot is not counted. |

---

## 1. Base

| ID | Name | Definition | CSDM |
|---|---|---|---|
| `base.kills` | Kills | Number of kills | ✅ |
| `base.deaths` | Deaths | Number of deaths | ✅ |
| `base.assists` | Assists | Enemy kills where the player is the `assister`, **flash assists excluded** | ✅ |
| `base.flash_assists` | Flash assists | Enemy kills with `assistedflash` credited to the player | ✅ |
| `base.assist_score` | Weighted assists | Assists + ⚙ `assist.flash_weight = 0.5` × flash assists: a flash assist counts, but less than an assist | — |
| `base.team_kills`, `base.suicides` | Team kills, suicides | Teammates killed by the player; deaths where the player is both attacker and victim | ✅ |
| `base.kd_diff` | K−D | kills − deaths | ✅ |
| `base.kpr`, `base.dpr`, `base.apr` | Per round | kills, deaths or assists ÷ rounds played | ✅ |
| `base.adr` | ADR | Sum of capped damage to enemies ÷ rounds played | ✅ (≤ 1 %) |
| `base.hs_pct` | HS % | Headshot kills ÷ kills × 100 | ✅ |
| `base.kast` | KAST | % of rounds played where the player got a **K**ill, an **A**ssist (flash assists excluded by default, ⚙ `kast.count_flash_assist = false`), **S**urvived (alive at round end and no death after it), or was **T**raded (§ 2) | ✅ (≤ 1 %) |
| `base.multikills_{1..5}` | 1K to 5K | Number of rounds with **exactly** N kills | ✅ |
| `base.rounds_with_kill_pct` | Rounds with a kill | % of rounds with at least one kill | — |
| `base.survival_pct` | Survival | % of rounds where the player is alive at round end **and does not die after it**: a death after the round end (an exit frag) drops the weapons, so it is not a survival | ✅ |

## 2. Duels and trades (priority)

**Core definitions**
- **Opening**: the first enemy kill of the round after freeze-time end. A death by a fall or the world (no killer) is not an opening.
- **Trade**: A is killed by enemy B at tick *t*. If a teammate C of A kills B within [*t*, *t* + W], the same tick included, then:
  - **A's death is traded**;
  - **C gets a trade kill**.
  - When A and B kill each other on the same tick, nobody is traded. A's own grenade or fire killing B after A's death does trade it.
- **W**, the trade window: ⚙ `trade.window_s = 5.0` (HLTV and CSDM convention). A 3-second variant is computed alongside with the `_w3` suffix (⚙ `trade.window_w3_s = 3.0`).
- **Trade opportunity**: A is killed by B. Every teammate C of A who is **alive** at that tick, **within D units of B's position**, and who **saw B within W** of the kill has a trade opportunity. "Saw" is the engine's spotting (`player_tick.spotted_by`, the radar's visibility, sampled at 16 Hz); a trade by C proves it too, since the spotting can lag behind a quick trade.
  - ⚙🎯 `trade.opportunity_distance = 1300` u (calibrated, [calibration.md](calibration.md)).
  - Distance alone counted teammates behind walls: on 42 corpus matches, 7,010 opportunities converted at 13.6 %; with the sighting, 1,974 converted at 48 % ([calibration.md](calibration.md)).

| ID | Name | Definition | CSDM |
|---|---|---|---|
| `duel.opening_kills` | Opening kills | Rounds where the player makes the opening kill | ✅ |
| `duel.opening_deaths` | Opening deaths | Rounds where the player is the opening victim | ✅ |
| `duel.opening_attempts` | Opening duels | Opening kills + opening deaths | ✅ |
| `duel.opening_success_pct` | Opening success | Opening kills ÷ opening duels × 100 | ✅ |
| `duel.opening_attempt_pct` | Opening frequency | Opening duels ÷ rounds played × 100 | — |
| `duel.opening_win_conversion_pct` | Opening conversion | % of rounds with an opening kill by the player that the team wins | — |
| `trade.trade_kills` | Trade kills | Trade kills made: kills of an enemy who killed a teammate of the player within W before | ✅ |
| `trade.traded_deaths` | Traded deaths | The player's deaths that were traded | ✅ |
| `trade.traded_death_pct` | Traded death % | Traded deaths ÷ deaths × 100 | — |
| `trade.untraded_deaths` | **Untraded deaths** | Deaths with a living teammate that were not traded (the product's signature metric). A death with no teammate left to trade it (the last player alive) is left out | — |
| `trade.slow_trade_pct` | Slow trades | Trade kills that took longer than ⚙ `trade.window_w3_s = 3.0`, within W, ÷ trade kills × 100 | — |
| `trade.trade_kills_w3`, `trade.traded_deaths_w3`, `trade.traded_death_pct_w3`, `trade.untraded_deaths_w3` | 3-second variants | The same four metrics with W = 3 s (⚙ `trade.window_w3_s = 3.0`) | — |
| `trade.kill_opportunities` | Trade opportunities | The player's trade opportunities (as defined above) | — |
| `trade.kill_conversion_pct` | Opportunity conversion | Trade kills ÷ trade opportunities × 100 | — |
| `trade.death_opportunities` | Tradable deaths | The player's deaths where at least one teammate had a trade opportunity | — |
| `duel.isolated_deaths` | Isolated deaths | **Untraded** deaths where the nearest living teammate was more than R units away. ⚙🎯 `isolation.radius = 1000` u (checked on the corpus and kept, [calibration.md](calibration.md)). A death with no living teammate (last player alive) is not isolated | — |
| `duel.isolated_death_pct` | Isolated death % | Isolated deaths ÷ deaths × 100 | — |
| `duel.duels_lost` | Duels lost | Deaths in a duel: killed by an enemy's gun (no grenade, fire, knife, zeus or bomb), not blind, having seen the killer (`spotted_by`) within ⚙ `duel.sight_s = 2.0` before. Shot in the back, burnt or flashed is not a duel | — |
| `duel.lost_without_damage_pct` | Duels lost without damage | Duels lost where the player had not hurt the killer earlier in the round ÷ duels lost × 100: duels lost on the aim (about half of them on the corpus) | — |
| `duel.peeks_lost` | Peeks lost | Duels lost where, in the second before the death, the player had been at least ⚙ `duel.peek_distance = 64` units from where they died (`moved_1s`): they peeked rather than held (about half of the duels lost on the corpus) | — |
| `duel.dry_peek_pct` | Peeks without the flash | Peeks lost with a flash still in the inventory ÷ peeks lost × 100: the flash that could have gone first | — |
| `duel.nearest_teammate_at_death` | Spacing at death | Median, over deaths with a living teammate, of the distance to the nearest one (u) | — |
| `clutch.attempts_1v{1..5}` | Clutch attempts | Rounds where the player becomes the last one alive on the team, facing N living enemies. Kills after the round end are ignored, only the enemies present in the round count, and when the last two players of a team die on the same tick nobody clutched | ✅ |
| `clutch.wins_1v{1..5}` | Clutch wins | …and the team wins the round, whether or not the clutcher survives | ✅ |
| `clutch.win_pct` | Clutch success | Clutch wins ÷ clutch attempts × 100, over all N | ✅ |

## 3. Positioning (priority)

These metrics are distributions per map and side, not one number per player: the registry exposes them as `table` metrics (`untraded.metrics.compute_table`), with the columns listed on each metric's page in [metrics/](metrics/README.md).

| ID | Name | Definition | CSDM |
|---|---|---|---|
| `pos.death_zones` | Death zones | Distribution of deaths by zone, per map and side, with the traded % for each zone | — |
| `pos.kill_zones` | Kill zones | Distribution of enemy kills by zone (killer position), per map and side | — |
| `pos.setup_zone_t20` | Position at T+20 s | The player's zone 20 s after freeze-time end (⚙ `setup.offset_s = 20`, applied when the round model is derived), over the rounds where the player is alive then, distribution per map and side: CT setups, T defaults | — |
| `pos.setup_diversity` | Predictability | Normalized entropy of that distribution, per map and side: entropy ÷ ln of the number of distinct zones used (0 = always the same spot, 1 = spread evenly; 0 with a single zone) | — |
| `pos.recurring_death_spot` | Recurring death spot | For each map and side: a zone holding ≥ X % of the player's **untraded** deaths, when the player played ≥ N rounds there. ⚙🎯 `pos.recurring_death_share = 0.25`, `pos.recurring_min_rounds = 32` (calibrated, [calibration.md](calibration.md)). **First building block of pattern-based advice.** | — |
| `pos.heatmap_points` | Heatmap points | Raw export of kill and death positions (killer and victim), per map and side. Rendering comes in phase 2. | ≈ |

## 4. Utility

| ID | Name | Definition | CSDM |
|---|---|---|---|
| `util.thrown_{flash,he,molotov,smoke,decoy}` | Grenades thrown | Counts by type (molotov and incendiary merged) | ✅ |
| `util.thrown_per_round` | Utility per round | Total thrown ÷ rounds played | — |
| `util.enemies_flashed` | Enemies flashed | Enemies blinded by the player's flashes for at least ⚙ `flash.min_blind_s = 1.0` | ≈ |
| `util.enemy_blind_time` | Blind time dealt | Sum of enemy blind durations (s), every blind (the minimum only applies to counts) | ✅ |
| `util.blind_per_flash` | Flash efficiency | Enemy blind time dealt ÷ flashes thrown | — |
| `util.teammates_flashed`, `util.team_blind_time` | Team flashes | Count (same minimum) and total duration on teammates, the player excluded | ✅ |
| `util.self_flashed` | Self-flashes | Times the player blinded themselves, same minimum | — |
| `util.empty_flash_pct` | Flashes on nobody | Flashes that blinded no living enemy, same minimum, ÷ flashes thrown × 100 | — |
| `util.flash_to_kill` | Decisive flashes | Enemies blinded by the player and killed by the player's team, the player included, **while still blind** (blind tick ≤ kill tick ≤ blind tick + duration; no minimum). One count per kill for each player whose flash was still active | — |
| `util.he_damage`, `util.he_team_damage` | HE damage | Capped damage to enemies and to teammates; self-damage counts as neither | ✅ |
| `util.he_team_hits` | HE on teammates | The player's HE grenades that took health from at least one teammate; self-damage does not count | — |
| `util.fire_damage` | Fire damage | Capped molotov and incendiary damage to enemies (fire ownership is verified, see demoparser2 issue #317) | ✅ |
| `util.grenade_rounds`, `util.unused_grenade_round_pct` | Grenades never thrown | Rounds started with a grenade in the inventory, and the share of them where the player threw none (a grenade picked up later does not count) | — |
| `util.unused_value_at_death` | Wasted utility | Value ($) of grenades in the inventory at death, averaged per death (buy prices: flash 200, HE 300, smoke 300, molotov 400, incendiary 500, decoy 50) | — |

`player_blind` also fires on players who are already dead: flash metrics only count blinds of living players. Fire damage counts only damage linked to one of the player's own grenades (fire and impact).

## 5. Economy

**Buy type per team and round** (v0, aligned with CSDM so it can be validated). The measured value is the team's average equipment value per player, at freeze-time end + 7 s.

| Type | Rule |
|---|---|
| **pistol** | First round of each regulation half |
| **eco** | ≤ $1,000 |
| **full** | ≥ $4,500 on CT, ≥ $4,000 on T |
| **force** | Previous round lost, and neither eco nor full |
| **semi** | Everything else |

⚙🎯 All thresholds are parameters (`buy.eco_max`, `buy.full_min_ct`, `buy.full_min_t`), applied when the round model is derived; they were checked on the corpus and kept ([calibration.md](calibration.md)).

| ID | Name | Definition | CSDM |
|---|---|---|---|
| `eco.buy_type` | Buy type | The player's team buy type per round (derived, exposed as a split: `Dataset.split(buy=...)`); the metric counts rounds per buy type with the % won | ✅ |
| `eco.win_pct_by_matchup` | Win % by economy | % of rounds won per (team buy type, opponent buy type) pair | — |
| `eco.equipment_lost_at_death` | Equipment lost | The player's equipment value at the tick of death, averaged per death | — |
| `eco.kills_vs_buy` | Kills by economy | Enemy kills split by (killer, victim) weapon class: the best weapon held, among `awp`, `rifle` (other snipers included), `heavy` (shotguns and machine guns), `smg`, else `pistol`. The killer's inventory is its last change before the kill, the victim's is read at the kill | — |

`eco.buy_type`, `eco.win_pct_by_matchup` and `eco.kills_vs_buy` are table metrics (§ 3).

## 6. Ratings

| ID | Name | Definition | CSDM |
|---|---|---|---|
| `rating.hltv1` | HLTV Rating 1.0 | (KillRating + 0.7 × SurvivalRating + MultiKillRating) / 2.7, with reference averages 0.679, 0.317 and 1.277 (public formula); a round of N kills is worth N² multi-kill points. Kills are enemy kills, deaths any death. Same formula as `rating_hltv_1`, published in `untraded` 0.0.1. | ✅ |
| `rating.hltv2_approx` | HLTV 2.0 (approx.) | 0.0073 × KAST + 0.3591 × KPR − 0.5329 × DPR + 0.2372 × Impact + 0.0032 × ADR + 0.1587, with Impact = 2.13 × KPR + 0.42 × APR − 0.41 and KAST in % (`base.kast`, same parameters). Can be negative (CS Demo Manager floors it at 0). **Always labeled "approx."** | ≈ |
| `rating.swing` | Win-probability swing | The player's swings (derived table `swing`: how much each of their kills, deaths, plants and defuses moved their team's chance of winning the round, by the open win-probability model 1.0, [winprob](winprob.md)), summed and divided by the rounds played, in percentage points. 0 is a player whose actions moved nothing on balance. Can be negative. Matches derived before the `swing` table existed are left out | — |
| `rating.untraded` | **Untraded Rating** (beta), the match rating | 1 + credit / s: the player's credit per round in the ledger (derived table `ledger`: every change of the round's win probability credited to someone, the hold left out and each round recentred so that its players average zero, [winprob](winprob.md)), in percentage points. s = 15.31 points per round for 1.00 (`rating-v2.json`), so that it spreads as HLTV 1.0 does. The average player of a match is 1.00. Matches derived before the `ledger` table existed have no value | — |
| `rating.untraded_level` | Untraded Rating level (beta) | What the player is worth, on the same scale: a ridge regression of the ledger's credit on kills, deaths and damage per round, trained to predict the credit of unseen rounds, centred on each match's players; the ledger corrects it by n / (n + k) as rounds add up (k not set yet: on 54 matches the box alone predicted best). Over several matches, the round-weighted average of each match's level | — |
| `rating.untraded_margin` | Untraded Rating margin | Half-width of its 95 % interval: 1.96 × the standard deviation of the player's credit per round ÷ √rounds ÷ s, with the rounds it stands on. Table metric (a margin is neither a total nor a rate: it is not compared with a reference) | — |
| `rating.untraded_parts` | Untraded Rating by action | Its parts in rating points: `shooting`, `utility`, `trade`, `objective`, `taken`, `team`, `balance` (the round recentring) and `baseline` (1.00); they add up to the rating. Table metric | — |

**Validation.**
- HLTV 1.0: the demos of the 1.0 era are CS:GO demos, which the CS2 parser does not read, so it is checked against independent calculations. The reference average player rates exactly 1.00. Over 18 Premier matches, the mean of each lobby is 0.99, ranging from 0.91 to 1.04. Against CS Demo Manager on 30 matches (E8), every gap comes from the rounds counted or from bots ([validation-csdm.md](validation-csdm.md)).
- HLTV 2.0 (approx.): HLTV does not publish the formula, and no published error margin was found for this community approximation. Over the same matches, its lobby mean is 1.10 and it correlates at 0.95 with the 1.0. Against CS Demo Manager, the formula is the same and every gap comes from its inputs (KAST, ADR, assists) or its floor at 0.

The **Untraded Rating** (beta) gives two numbers on one scale where 1.00 is the average player of a match: `rating.untraded`, what the player's actions were worth in the match (the ledger), and `rating.untraded_level`, what the player is worth (a box score calibrated on the ledger). Its models and its scale are measured on demos from consenting high-level players only ([ADR 0010](adr/0010-reference-data-and-corpus.md), [winprob](winprob.md)). On 54 matches, the level predicts the other half of a match better than HLTV 1.0 does, on HLTV 1.0 itself. Version 1.0 of `rating.untraded` was built on `rating.swing`, which stays for the 2D viewer.

## 6b. Team metrics

A team metric describes one **side of a match** (`team` A or B), not a player (`kind = "team"`, `compute_team`). It returns **counts**, never rates: rows of `key`, `sub_key`, `cases` and `hits`, the rate being hits ÷ cases. Counts add up, so a team's rate over many matches is recomputed over all their rounds, never averaged per match (§ 0). Which side is a team's is decided when the numbers are read: the side where at least 3 players of its roster on the match's date played, so the computation never depends on a roster. Only rounds whose winner is known count (a last round cut by the end of the demo is left out); overtime rounds count like the others. Team metrics read whole matches: `Dataset.split` does not apply to them.

| ID | `key` | `sub_key` | `cases` | `hits` |
|---|---|---|---|---|
| `team.site_t` | The site of the plant: `A`, `B`, `none` (no plant), `unknown` (the planter's place names no site) | — | Rounds the side played on T | Rounds won |
| `team.take_t` | The site the side took: `A`, `B`, `none` (no take) | Empty for the total; for `A` and `B`, `early` or `late` (taken before or after 40 s), and `early_smoke` or `late_smoke` for those with a T smoke on the way | Rounds the side played on T | Rounds won |
| `team.post_plant` | The site of the plant (`A`, `B`, `unknown`) | Players alive at the plant, `{us}v{them}` (e.g. `3v2`) | Rounds on T with the bomb planted | Rounds won |
| `team.retake` | The site of the enemy's plant | Players alive at the plant, `{us}v{them}` | Rounds on CT with an enemy plant | Rounds won |
| `team.buy` | The side's buy type (§ 5) | The enemy's buy type | Rounds | Rounds won |
| `team.trades` | A player of the side (SteamID) | Empty for the total, else the teammate (SteamID) who traded the death | The player's deaths, all of them as in `trade.traded_death_pct` (in the rounds with a known winner) | Deaths traded within the trade window, § 2 (in total, or by that teammate) |

A bomb **planted** after the round was decided (the last defender killed, then the bomb planted) is no plant: the round counts as `none`, and in neither post-plants nor retakes, as in the ledger (§ 6). Players **alive at the plant** are those present in the round (`round_player`) minus those of them dead at the plant's tick or before; a bot's death counts for nobody. A site is **taken** at the first second at least 2 living Ts stand in its zone, read once per second from the game's place names grouped by map (`untraded.zones`: lanes `A`, `M`, `B` and spawns, and the places of each site); once the bomb is planted only the plant's site counts, and a plant without such a second takes its site at the plant. Here every plant counts, even after the round was decided. A take is **early** before 40 s after freeze-time end. A take is **with smokes** when a T smoke bursts in the site's lane or in the CT spawn from 15 s before the take to 1 s after; a grenade's place is the place most often named for the players nearest its burst, in the same match. A map without a zone table (Overpass, Train, Vertigo...) has no `team.take_t` rows. A death is **traded** as in § 2: a teammate kills the killer within the window, both ends included (the `death` table, built from `kill`). A player can trade their own death (their grenade or fire kills the killer); a bot of the side that trades a death adds to the total but links no player.

## 7. Splits available in v1

Every metric can be computed on any subset of rounds. `Dataset.split` keeps the rounds a player played:
- on a **map** (`map=...`);
- on a **side** (`side="CT"` or `"T"`);
- with a **team buy type** (`buy=...`, § 5).

The matches a dataset is built from (`Dataset.from_matches`) choose the rest: a **source** (Premier, FACEIT, scrim) or a **period**, such as the self reference below. A split by **half** is not built in yet.

By design, there are no splits by fatigue, tilt, time of day or ping.

### Self reference

A session is compared with the player's own reference ([ADR 0010](adr/0010-reference-data-and-corpus.md), `untraded.reference`, `untraded reference`):
- the reference covers the ⚙ `reference.window_days = 30` days **before** the session's first day. The session itself is excluded, so that a very good or very bad evening does not pull its own reference towards it;
- it is computed over **all the rounds** of those matches (§ 0), never averaged from per-match values;
- it is shown only from ⚙ `reference.min_matches = 5` matches and ⚙ `reference.min_rounds = 100` rounds. Below that, the comparison says there are not enough matches yet;
- **totals** (counts, damage in HP, blind time dealt) are compared **per round**, since the session and the reference do not have the same number of rounds. Rates, ratios and medians are compared as they are. A test checks this classification on every metric: on the same match counted twice, a total doubles and a rate does not;
- dates are match days (`match.played_at`): a match played earlier on the session's first day is in neither. Undated matches are left out of the reference;
- the **spread** (`reference_p10`, `reference_p90`) is the 10th and 90th percentile of the player's **per-match** values over those same matches (totals per round, as above), by linear interpolation between the order statistics (the default of numpy). It is a band, not a second estimate: the reference itself stays the pooled value. It is shown only from ⚙ `reference.min_spread_matches = 10` matches (and as many values for the metric), and a match the player played for fewer than 10 rounds is left out of it. Caveat: the band is the range of **one match**, and a session is about two, so a session is less dispersed than the band: a session inside it says little, and one outside it says more. A metric that cannot be computed on a single match (it needs more rounds than a match holds) has no band.

---

## 8. Out of v1 (for reference)

| Topic | Phase |
|---|---|
| Aim level 1: accuracy by weapon, distance and movement; counter-strafing; time to damage | 2 |
| Untraded Rating on the 1.00 scale (§ 6): done in beta | 2 |
| Typical positions by clustering, arrival timings, team spacing at first contact | 2-3 |
| Team stats: executes, setups, trade network, retakes and post-plants | 3 |
| True line of sight, crossfire exposure, aim level 2 | 5 |
