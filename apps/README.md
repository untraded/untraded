# Apps

Product services, all AGPL-3.0-only. `compose.yaml` runs the first four together ([docs/self-hosting.md](../docs/self-hosting.md)); each app has its own README.

| App | Language | Role |
|---|---|---|
| [`collector`](collector/) | TypeScript | Follows players' Valve matches (Premier): Steam share-code chain, Game Coordinator bot, one `download` job per new match. Asks again for the demos Valve does not have yet |
| [`worker`](worker/) | Python | Consumes the PostgreSQL job queue and runs the `untraded` library: `download`, `ingest_upload` (demos players send), `parse` (tables, metrics, round replays, swings), `session` (reports and advice), `notify_session` (a summary of the report sent to the player), `erase_player`, and the teams' jobs (access to matches, clips, Discord reports). When idle: references by level, checks of FACEIT matches, raw demo retention |
| [`api`](api/) | Python (FastAPI) | Steam sign-in (by invitation, or open with a cap), under row-level security: matches, round replays, sessions, habits, advice feedback, demo uploads, FACEIT links, notifications, teams, consent, erasure, admin |
| [`web`](web/) | TypeScript (Next.js, Tailwind, shadcn/ui, PixiJS) | The site, in English and French: landing page, home, matches, match page, 2D round viewer, session reports, habits, progress, formulas, demo upload, a team's space, settings, onboarding and admin. Installs as an app. It relays `/api/*` to the API |
| [`extension`](extension/) | TypeScript (WebExtension) | Firefox and Chrome extension: when a player opens a FACEIT demo, sends its link to their instance, which downloads it |

The database migrations live in `db/` (`untraded-db`), and what the API and the worker share in `stores/` (`untraded-store`).

Not built yet: Renown as a source of matches, the scrim webhook for MatchZy (see [docs/roadmap.md](../docs/roadmap.md)). The first prototypes live in `spikes/`.
