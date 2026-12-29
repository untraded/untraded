# Roadmap

What Untraded does today, what is being worked on, and what may come next. Nothing here is a promise, and there are no dates.

Other documents name the project's phases: 0 (experiments), 1 (metrics engine), 2 (solo beta), 3 (team beta), 4 (hosted version), 5 (later). Phases 0 and 1 are done, phase 2 is under way, and much of phase 3 is already built.

## Done

**Metrics engine** ([`packages/untraded-py`](../packages/untraded-py/README.md))

- Demo parsing into documented tables, a round model, and versioned metrics: duels and trades, positioning, utility, economy, team play ([formulas](metrics/README.md)).
- Shared stats checked against CS Demo Manager on 30 matches, every gap explained ([validation-csdm.md](validation-csdm.md)).
- An open win-probability model, the swing of each action, and the Untraded Rating built on that model ([winprob.md](winprob.md)).

**Getting matches**

- Premier: matches are collected automatically, from a player's Steam codes. If Valve does not have a demo yet, Untraded keeps asking for 48 hours.
- FACEIT: the browser extension for Firefox and Chrome ([`apps/extension`](../apps/extension/README.md)), or the demo file.
- ESEA and scrims: the demo file, sent from the site.

**For a player**

- Session reports: up to three priorities with their rounds, the other points found, and the follow-up of the previous priorities ([advice.md](advice.md)). In a coach's or an analyst's tone, in English and French.
- A session compared with the player's last 30 days, in its own mode when that is enough, else with players of the same level when the instance has enough of them (by Premier rating or FACEIT ELO).
- Habits over 30 days against a level ([habits.md](habits.md)), and a progress page.
- Match pages, match lists filtered by mode and map, and a round viewer on our own models of the maps (or flat, on our own radars), which takes the player from one example of a priority to the next.
- A summary of the report, with a link, sent by app notification or Discord direct message, and a site that installs as an app.
- Consent, opt-out of the level references, and erasure of the account from the site.

**For a team** ([ADR 0012](adr/0012-team-access-and-permissions.md))

- Teams created by an admin, invitation links, a roster with stand-ins, configurable roles, and each player's choice to share their solo matches or not.
- The team's matches from its own side, and matches sent for the team alone.
- Tactical stats: sites, post-plants and retakes, economy, trades.
- Round review: comments, tags, playlists, and a search of rounds by situation.
- A stratbook with lineups, strats, execs and short clips.
- A report after a match or an evening, in the team's Discord channel.

**Running an instance** ([self-hosting.md](self-hosting.md))

- Docker Compose with published images, daily database dumps, an admin area, sign-up by invitation or open with a cap, and an optional public demo.

## In progress

- **The solo beta**: making the reports clearer and the advice more accurate. The rules' thresholds are still to be calibrated on more sessions.
- **The Untraded Rating** is in beta: its scale rests on a small set of matches. A new model or a new scale changes the metric's version.
- **Team mode** is in beta, and off by default (`UNTRADED_TEAMS`). Each member agrees to a text of the team's own before anything of theirs opens to it ([self-hosting.md](self-hosting.md#teams)).

## Planned

**Matches and analysis**

- Renown as a source of matches.
- Exports from the site.
- More habits, on utility, positions and economy.
- Priorities ordered by what a mistake costs in the open rating.
- A stronger win-probability model, kept only if it predicts better on matches it has not seen.
- Distances along the map's paths, and zones named as players call them.
- Pattern detection, true line of sight and deeper aim metrics.
- Optional summaries written by a language model, based only on computed evidence.

**Teams**

- A webhook that receives scrims from a MatchZy server.
- Public profiles, for players who choose to have one.
- Opponent scouting.

**Platform**

- A full hosted version, beyond today's beta site, with a pool of bots, adaptive polling and better monitoring. The code stays open.
- A public API and plugins.
