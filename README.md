<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/untraded-horizontal-long-paper.svg">
    <img alt="Untraded" src="docs/brand/untraded-horizontal-long-ink.svg" height="48">
  </picture>
</h1>

**Never die untraded.**

Untraded is an open-source, self-hostable Counter-Strike 2 analyzer and coach. It gets your matches, parses the demos and, after every session, gives you one to three things to work on, each with the rounds that prove it. Then it measures whether they improve. Every metric has a public formula.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/showcase/viewer-en-dark.webp">
    <img alt="The 2D viewer of a round: the players on the map, the timeline of the kills and the win-probability curve" src="apps/web/public/showcase/viewer-en-light.webp" width="560">
  </picture>
</p>

> **Status: beta.** The solo side works from end to end. Team mode is newer, and off by default on an instance. See the [roadmap](docs/roadmap.md).

## Try it

[app.untraded.gg](https://app.untraded.gg) has a public demo: a full account, read-only, on real matches with every player anonymized. It needs no sign-up. To see your own matches, sign in there with Steam (places are limited: when the beta is full, you can ask for one), or [host it yourself](#self-hosting).

## What it does

- **Session reports.** Up to three priorities, from [open rules](docs/advice.md). Each has its rounds, a drill or an adjustment, and an indicator followed in the next sessions. A summary with a link to the report can reach you as an app notification or a Discord message.
- **Round viewer.** Each round is replayed on a scale model of its map, or flat on our own radar. A priority opens its rounds just before the moment to review, and takes you from one example to the next. The [win-probability](docs/winprob.md) curve shows what swung the round.
- **Fair comparisons.** A session is compared with your own last 30 days, in the same mode when you have enough matches in it. While you have too few matches, a Premier or FACEIT session is compared with players of your level, once the instance has enough of them.
- **Habits and progress.** The [habits](docs/habits.md) that come back over your last 30 days, and your key figures session after session.
- **An open rating.** The Untraded Rating (beta) measures how much your actions moved the round's win probability, and shows its parts and its margin.
- **Teams** (beta, off by default). Matches seen from your side, tactical stats, rounds searched by situation, comments and playlists, a stratbook with clips, roles, and a report in your Discord channel.
- **Open data.** [Every formula](docs/metrics/README.md) is documented and versioned. On your own instance, you can query matches, rounds, events and metrics with SQL; the finer detail is in Parquet files. Players can erase their account and data from the settings.

## Where matches come from

| Mode | How |
|---|---|
| Premier | Automatic, once you have given your two Steam codes |
| FACEIT | With the [browser extension](apps/extension/README.md) (Firefox, Chrome): you click "Watch demo", and Untraded fetches the demo. Or send the file. On your own instance, [turn it on first](docs/self-hosting.md#faceit-matches) |
| ESEA, scrims | Send the demo from the site |

Competitive and Wingman matches are not analysed. Untraded only reads demos, after the match: it never touches the game.

## Self-hosting

You need Docker with Compose, a [Steam Web API key](https://steamcommunity.com/dev/apikey) and a **secondary** Steam account for the bot that asks Valve for the demos. Each player to follow also gives two Steam codes: their match history authentication code and a recent share code.

```bash
git clone https://github.com/untraded/untraded.git
cd untraded
```

Put four variables in a `.env` file, next to `compose.yaml`:

| Variable | Value |
|---|---|
| `UNTRADED_DB_PASSWORD` | a password of letters and digits |
| `UNTRADED_SECRET_KEY` | the output of `openssl rand -base64 32` |
| `STEAM_WEB_API_KEY` | your Steam Web API key |
| `BOT_ACCOUNT_NAME` | the bot's account name |

```bash
docker compose up -d
```

This starts PostgreSQL, the collector, the worker, the API and the site, from published images. Then log the bot in and add yourself as a player: two commands, in [First start](docs/self-hosting.md#first-start). On that machine, the site is at `http://localhost:3000`. By default, only invited players can sign in.

[docs/self-hosting.md](docs/self-hosting.md) covers the rest: HTTPS, FACEIT, teams, notifications, backups, updates, and building the images yourself.

## The metrics library

The metrics engine works alone, as a library and a command line, with Python 3.11 or later:

```bash
pip install untraded
untraded analyze match.dem --mode premier
```

Its shared stats are [checked against CS Demo Manager](docs/validation-csdm.md) on 30 matches. The version on PyPI may be older than the code here. See [packages/untraded-py](packages/untraded-py/README.md).

## Repository layout

| Path | What | License |
|---|---|---|
| `packages/untraded-py` | Python library and command line: parsing, metrics, advice rules, win probability ([PyPI](https://pypi.org/project/untraded/)) | MIT |
| `packages/untraded-js` | TypeScript helpers ([npm](https://www.npmjs.com/package/untraded)) | MIT |
| `apps/` | Collector, worker, API, web app and browser extension ([apps/README.md](apps/README.md)) | AGPL-3.0-only |
| `db/` | Database migrations ([db/README.md](db/README.md)) | AGPL-3.0-only |
| `stores/` | What the API and the worker share: clip storage, sealed secrets, Discord and push messages | AGPL-3.0-only |
| `docs/` | Formulas, advice rules, self-hosting, [architecture decisions](docs/adr/README.md) | AGPL-3.0-only |
| `corpus/` | Manifest of reference demos (the demos are never committed) | AGPL-3.0-only |
| `spikes/` | Early experiments, kept for the record | AGPL-3.0-only |

Every file declares its license ([REUSE](https://reuse.software)). Our radars (`apps/web/public/radars/`), which we draw from the maps' navigation meshes, and the models of the maps made from them (`apps/web/public/relief/`) are CC BY 4.0, except `sample-round.json`, MIT like the fixture it is cut from. The logo has its own terms (see [Name and logo](#name-and-logo)).

## Contributing

Contributions are welcome, and the metrics engine is the easiest place to start. Read [CONTRIBUTING.md](CONTRIBUTING.md). You sign a light [Contributor License Agreement](CLA.md) with a comment on your first pull request.

You need Python 3.14, Node.js 22 or later, [uv](https://docs.astral.sh/uv/), [pnpm](https://pnpm.io) and [just](https://just.systems). With [mise](https://mise.jdx.dev), `mise install` sets them up. Linux, macOS and Windows are supported.

```bash
just install   # Python and TypeScript dependencies
just check     # lint, types, tests, licenses
```

## Name and logo

The code is free software, but the Untraded name and logo are trademarks. You may use them to talk about the project or link to it, and to run an unmodified instance for yourself, your team or your club. A fork needs its own name and logo. See [TRADEMARKS.md](TRADEMARKS.md).

## Disclaimer

Untraded is not affiliated with Valve, HLTV, FACEIT or Leetify. Counter-Strike is a trademark of Valve Corporation.
