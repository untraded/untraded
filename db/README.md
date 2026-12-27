# untraded-db

Database migrations of the Untraded services (ADR [0006](../docs/adr/0006-schema-ownership.md) and [0011](../docs/adr/0011-phase-2-database-schema.md)). The schema is owned by Python: every change is an Alembic migration here. The collector (Node) writes plain SQL against it with `pg`.

```bash
just db-up        # PostgreSQL 16 for development (compose.dev.yaml)
just db-migrate   # apply every migration (uv run untraded-db upgrade)
just db-down      # stop it (the data volume is kept)
```

The connection comes from `UNTRADED_DATABASE_URL`, for example `postgresql+psycopg://untraded:untraded@localhost:5432/untraded`, the development default. In `compose.yaml`, the `migrate` service runs `untraded-db upgrade` before the other services start.

| Command | |
|---|---|
| `untraded-db upgrade [revision]` | apply the migrations (default: all, `head`) |
| `untraded-db current` | the revision of the database |
| `untraded-db history` | the migrations |
| `untraded-db revision -m "..."` | write a new empty migration |

| Migration | |
|---|---|
| 0001 | the reference schema of ADR 0011 |
| 0002 | match end times, sign-in sessions, play sessions and their report, the API role `untraded_api` |
| 0003 | which way is an improvement for each metric (`metric_definition.better`) |
| 0004 | references by level (`level_reference`), and which reference a session report used |
| 0005 | advice tied to its session report, and the API's right to record votes |
| 0006 | what each rate stands on, and which metrics can be negative (`metric_definition`) |
| 0007 | what each player agreed to (`consent`, `consent_current`): analysis, and the research corpus |
| 0008 | invitations, the account created at the first sign-in, and the player's own consent and source |
| 0009 | erasing a player: the account marked deleted, the `erase_player` job queued |
| 0010 | demos sent by players: why an upload was refused, and the functions the API records and lists them with |
| 0011 | invitation requests from Steam accounts that are not invited (`invitation_request`, `request_invitation`) |
| 0012 | the Untraded Rating in the wide view of the current values (`metric_wide_current.untraded`) |
| 0013 | a flash that blinds a bot: `blind.victim` may be null, like `kill.victim` |
| 0014 | every finding of a session is kept: `advice.priority` goes past 3 for the other findings |
| 0015 | the spread of a reference: `reference_p10`, `reference_p90` (`play_session_metric`), `p10`, `p90` (`level_reference`) |
| 0016 | teams: roles, roster, invitation links, permissions checked in the database (ADR 0012) |
| 0017 | a new reason a workspace sees a match: `team`, a match the team sent itself |
| 0018 | demos a team sends for itself, and the deletion of a team |
| 0019 | a team's review: comments, tags and playlists of rounds |
| 0020 | team metrics, per side of a match (`team_metric_value`) |
| 0021 | a match is read only through a workspace whose role grants `matches.read` |
| 0022 | a team's video clips, and the `stratbook.edit` permission |
| 0023 | open sign-up, up to a number of accounts |
| 0024 | the priorities of the job queue: a match just played before a new player's past month |
| 0025 | a team's side in a match, kept; a team deleted by an admin |
| 0026 | FACEIT links: the browser extension's token, and the FACEIT match of each upload |
| 0028 | a team's own roles (`roles.manage`); there is no 0027 |
| 0029 | the stratbook: lineups, strats and execs |
| 0030 | a team's report in a Discord channel (`discord.manage`) |
| 0031 | habits: the model of each level reference, and the player's settings |
| 0032 | FACEIT levels: each match checked against FACEIT's statistics, and the players' ELO |
| 0033 | notifications: the player's switches, their devices, and what was sent |
| 0034 | the demos Valve does not give yet, asked for again (`demo_request`) |
| 0035 | functions only: a FACEIT match confirmed counts as imported for the other players it counts for, and an upload that failed for another reason than its sender no longer takes a place in their day |
| 0036 | the visits that reach each step before an account, as totals per day (`signup_count`) |
| 0039 | the test message a player sends themselves from their settings (`notification_test`) |
| 0042 | the other followed players of a match not analysed yet, who take it over when its player leaves (`match_follower`) |
| 0040 | a mark of the extension's link, for the site to start an import only with the extension of the account signed in |
| 0037 | each member's agreement to their team (`team_agreement`): a membership without one opens nothing; every invitation link is made anew |

- **Migration 0001** is the reference schema validated in ADR 0011, frozen: `docs/db/schema.sql` must stay identical to it, which a test checks.
- **Later changes** are new migrations, never edits of an applied one. They form one line from 0001, and each one goes down and up again (`db/tests`).
- **CI** applies every migration to PostgreSQL 16, then runs the tenant isolation check `docs/db/rls-check.sql`.
