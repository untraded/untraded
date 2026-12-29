<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# web

The web app (Next.js, React Server Components, Tailwind, a small WebGL2 engine of our own for the
models of the maps, PixiJS for the flat radars).
AGPL-3.0-only. In English and French.

```bash
pnpm --filter @untraded/web dev    # http://localhost:3000, with the API on http://localhost:8000
```

| Variable | Default | Role |
|---|---|---|
| `UNTRADED_API_INTERNAL_URL` | `http://localhost:8000` | how the web server reaches the API |
| `UNTRADED_SITE_URL` | unset | the site's address as browsers see it: the share image and the icons are linked from it |
| `UNTRADED_DISCORD_URL` | unset | an invitation link to the instance's Discord server (`https://discord.gg/...`), shown on the sign-in page; unset hides it |
| `UNTRADED_DEMO_STEAM_ID` | unset | the API's demo account (same value): set, the signed-out landing page offers the read-only demo (`/api/auth/demo`); unset hides the button |
| `UNTRADED_NOESIS_PAGE` | `off` | `on` serves `/from-noesis`; anything else answers 404 there |
| `UNTRADED_SEARCH_ENGINES` | `off` | `on` lets search engines list the public pages (`lib/search-engines.ts`); anything else marks every page `noindex` and leaves `/sitemap.xml` a 404 |
| `UNTRADED_OPERATOR_NAME`, `UNTRADED_OPERATOR_EMAIL` | unset | the data controller and their contact, named in the consent text players agree to |
| `UNTRADED_HOSTING` | unset | where the data lives, as the consent text states it |
| `UNTRADED_DEMO_RETENTION_DAYS` | unset | the worker's raw demo retention, stated in the consent text (unset: kept; `0`: deleted once parsed) |
| `UNTRADED_TIME_ZONE` | `Europe/Paris` | time zone of dates and times until the player's browser sends its own (cookie `untraded_tz`, set on the first visit); an unknown IANA name falls back to the default |

## Pages

| Page | |
|---|---|
| `/` | signed out: the landing page (one death of a real round on the model of its map, an example priority with its rounds, where matches come from), with sign-in with Steam (and why it failed, `?signin=`) and the demo when the instance has one. Signed in: the home page (the latest session and its priorities, what to work on before playing again, the previous priorities' progress, the matches still being analysed), `/welcome` while the consent is missing, or once for a new player with nothing coming in yet. Before the first priorities, it says how many matches are missing and what brings the next ones |
| `/welcome` | a new player's first steps: the consent text (box 1, box 2), "Where do you play?" (FACEIT, Premier, both, or later), then `?play=faceit` (install and link the extension where the browser has a link for it, else send files; on a phone, the link to `/faceit` to go on at the computer) or `?play=premier` (their two Steam codes). Only the consent is required; the answer is kept in the `untraded_start` cookie |
| `/faceit` | the short address of the FACEIT step, to open on a computer or in another browser: redirects to `/welcome?play=faceit`, or, signed out, to `/` with the `untraded_go` cookie (one hour): back from Steam, the API sends the player here again. The cookie is `Secure` when `UNTRADED_SITE_URL` is `https` |
| `/sessions`, `/sessions/{id}` | the play sessions, and a session's report (the product's central screen): reference, priorities with their evidence and rounds to review, follow-up, every metric against the reference |
| `/matches`, `/matches/{id}` | the matches, and a match seen from the player: rounds, the rounds the priorities flag, their numbers on each side, both teams |
| `/matches/{id}/rounds/{n}` | one round, replayed on the model of its map (`public/relief/`) or, at the player's choice, flat on our own radar (`public/radars/`), with its win-probability curve and swings (`?t=` the tick it opens on, `?player=` the player followed); opened from a finding of a report (`?e=` the event's tick, `?p=` the finding's rule, `?s=` the session), it asks that finding's question, answers it, and leads from one of its proofs to the next |
| `/habits` | what the player always does over 30 days, against their level or the one above, in Premier or on FACEIT (`docs/habits.md`) |
| `/progress` | the player's key figures session after session against their reference (last 10 sessions, 30 days, 3 months or all), and the previous priorities |
| `/upload` | sending a demo (FACEIT, ESEA, a scrim, or a Premier match the bot missed), with what became of those of the last 30 days |
| `/formulas`, `/formulas/{id}` | every metric's formula, from `docs/metrics/` (read at run time, shipped in the image), with the player's last value |
| `/settings` | tone (coach or analyst), language, theme (system, light, dark), notifications (the app's on each device, the Discord bot's messages; `?discord=` how linking went), consent (read the text, change box 2, withdraw), codes (again when the collector fails), the browser extension's link, the level references (opt out), the habits' level, and erasure of the account |
| `/teams/{slug}` | a team's space: its home, `/matches` (read from the team's side), `/stats`, `/rounds` (filtered by situation: a list, or with `?view=radar` the rounds of one map laid over each other on its radar: the positions at one instant, or with `&show=` the `kills` or the grenades of one kind, `smoke`, `flash`, `he` or `fire`), `/review` (comments, tags, playlists), `/stratbook`, `/members`, `/roles`, `/upload` |
| `/teams/{slug}/agreement` | the team's agreement, for a member who has not given it (or not to this version): every page of the team leads here until they agree or leave |
| `/join/{token}` | a team's invitation link: the team's agreement, a box to tick, then joining |
| `/from-noesis` | for players who leave Noesis, which announced it would close on 31 December 2026: what to save (the text changes by itself once the day is over), what they find here today, what is missing, and the ways in (the demo account, signing in with Steam). Public, no link leads to it, and 404 unless `UNTRADED_NOESIS_PAGE=on` |
| `/robots.txt`, `/sitemap.xml` | for search engines, by `UNTRADED_SEARCH_ENGINES` and `UNTRADED_SITE_URL`, read as the site runs. A new page is `noindex` until it calls `publicPage`; add it to `publicPages` too |
| `/admin`, `/admin/teams`, `/admin/funnel`, `/admin/health` | admins only: the teams (create, delete), every player, from invited to followed (invite, withdraw an invitation, pause, resume or remove a source, erase), where players stop from the landing page to coming back (totals, nobody named), and how the server is doing (database, jobs and the last failed ones, collection, backups, disk) |

## How it works

- **Server first.** Pages call the API from the server and forward the session cookie. Forms
  (sign-out, language, tone, theme, votes, consent, codes, erasure, the admin's actions) are
  server actions. Client JavaScript is kept to what needs it: the upload form (progress bar),
  the round viewer, the charts, menus.
- **One origin.** The web relays `/api/*` to the API (`app/api/[...path]/route.ts`), redirects,
  cookies and streamed bodies included: the API's session cookie is the web's, and a reverse
  proxy only has to reach the web. The browser itself calls `/api` for the sign-in, the upload
  (`POST /api/uploads`), the round replays and a team's rounds on the radar. Run the API with `UNTRADED_PUBLIC_URL=<site>/api`
  and `UNTRADED_WEB_URL=<site>` (locally `http://localhost:3000/api` and
  `http://localhost:3000`). Behind a proxy, send `/api/uploads` to the API directly: see
  `docs/self-hosting.md`.
- **Languages.** No locale in the URL: the `untraded_locale` cookie (set by the switcher), else
  the browser's languages (`next-intl`, `messages/{en,fr}.json`). Every string goes through
  the messages. The other choices are cookies too: `untraded_tone`, `untraded_theme`,
  `untraded_sidebar`, and `untraded_round_view` (`model` or `flat`: how a round is looked at).
- **When a page fails.** `app/error.tsx` (a page, inside the site's frame) and
  `app/global-error.tsx` (the frame itself: the API is down or restarting) say so in the player's
  language and theme, with a button that loads the page again. They call nothing, and show nothing
  of the error, which stays in the server's log (or the browser's console).
- **The pictures of the repository's README** (`public/showcase/`) are taken on the mock API, one file
  per theme; the site shows none of them. Never take them on a real account.

## Working without the API

`apps/web/dev/mock_api.py` mocks the API with invented, seeded data covering every screen: the
three kinds of reference, priorities with evidence, follow-up, matches in every status, uploads,
the admin pages, and round replays for the viewer (with `uv run`). Each
is on the map of its match: Cache and Dust2, from the fixtures. A match on another map has none,
unless `MOCK_ROUNDS` names a folder with rounds of your own, one fixture per map (see the top of the
file). Signing in goes straight through, with no Steam.

```bash
uv run python apps/web/dev/mock_api.py                     # http://127.0.0.1:8077 (MOCK_PORT)
UNTRADED_API_INTERNAL_URL=http://127.0.0.1:8077 MOCK_WEB_URL=http://localhost:3000   pnpm --filter @untraded/web dev
```

The signed-in player starts followed and admin. `/api/mock/library/<state>` changes what they have so
far: `all`, `none`, `fetching`, `importing`, `failed`, `few`, `fewimporting` or `enough` (a new FACEIT
player: `/api/mock/state/joined`, `/api/mock/teams/none`, `/api/mock/faceit/unlinked`, then
`/api/mock/library/none`). To see each onboarding screen, open
`/api/mock/state/<state>` on the site: `joined`, `consented`, `followed`, `error` (Valve refuses
their code), `withdrawn`, `outdated` (a newer consent text), `nokey` (the server cannot keep codes)
or `player` (not an admin). Codes that answer like Steam would: the auth code `XXXX-XXXXX-XXXX`
and the share code `CSGO-00000-00000-00000-00000-00000` are refused (422), and `STEA-MDOWN-0503`
stands for Steam not answering (503).

Notifications: `/api/mock/notifications/<state>` sets the channels: `new` (both offered, nothing on),
`on`, `elsewhere` (on for another device), `nodevice`, `paused`, `unlinked`, `unreachable` (the bot
cannot write), `noserver`, `pushonly`, `discordonly` or `off` (an instance without keys). Linking
Discord comes back linked at once; `/settings?discord=<outcome>` shows the other outcomes. The report
offers the notifications in the `new`, `nodevice`, `pushonly` and `discordonly` states, until "Later" or "No
thanks" (`untraded_notify_offer` in the browser's storage). A browser subscribes for real, but the
mock sends nothing: to try a message, build the site and deliver one from the browser's developer
tools (Application, Service workers, Push).

Teams: `/api/mock/teams/<state>` sets the player's teams (`owner`, `coach`, `viewer`, `none`…, listed
in `dev/mock_api.py`), and their agreement: `toagree` (an owner who has yet to agree),
`toagreeplayer` (a player who has yet to), `newtext` (the text changed), `unknowntext` (a version the
site has no text for), `pending` (members who have not agreed, seen by the owner) or `pendingcount`
(the same, seen by a player).

Uploads: `/api/mock/uploads/<refusal>` sets why a new demo would be refused (`off`, `disk_full`,
`consent`, `quota`, `busy`, or `none`). A demo sent is processed for 20 seconds, then its file
name decides what became of it: `notademo`, `corrupt`, `compet` (Competitive), `notme` (the
player is not in it) or `broken` (parsing failed); any other name becomes a match.

A team's rounds on the radar: `/api/mock/overlay/<state>` sets what comes back: `on` (each round as the
viewer replays it), `varied` (no two rounds alike), `many` (over 100 on a map), `partial` (some without
a replay), `none`, `slow`, `busy` or `failed`. The mock only has Cache's positions, so every map but Nuke is
drawn on Cache's radar.

`pnpm test` covers the formatting, the language choice, onboarding, uploads, the notifications, the replay and
win-probability helpers; `pnpm build` checks every page.
