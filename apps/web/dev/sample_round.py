# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Makes the round of the public page, `public/relief/sample-round.json`.

    uv run python apps/web/dev/sample_round.py

A round of an anonymized fixture of `packages/untraded-py`, replayed by the library
(`untraded.replay`, `docs/replay-format.md`) and cut to the seconds around one death: two samples
in three are left out, the players get invented names, the ticks start at 0 and the grenades are
numbered from 1. What the page says of it is `HERO` in `src/lib/landing.ts`: `test/landing.test.ts`
reads both. Run it again when the format changes.
"""

import json
from pathlib import Path
from typing import Any

from untraded import fixtures
from untraded.replay import build_replays

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "packages" / "untraded-py" / "tests" / "fixtures" / "premier-half"
OUT = ROOT / "apps" / "web" / "public" / "relief" / "sample-round.json"

ROUND = 12
# In seconds: how long before the death it starts, and how long after it ends.
BEFORE, AFTER = 9, 3.125
# One sample in three: enough to move by.
KEEP = 3
# The player who dies, by their number in the fixture. Their name is not shown: the page says "you".
HERO = "1"
NAMES = ["you", "Quill", "Marlow", "Kestrel", "Juno", "Pike", "Brindle", "Oxide", "Vireo", "Tamsin"]

Json = dict[str, Any]


def cut(replay: Json) -> Json:
    rate = replay["tickrate"]
    death = next(k["tick"] for k in replay["kills"] if k["victim"] == HERO)
    start, end = death - round(BEFORE * rate), death + round(AFTER * rate)
    kept = [i for i, tick in enumerate(replay["ticks"]) if start <= tick <= end][::KEEP]

    def moved(row: Json, *keys: str) -> Json:
        return row | {key: row[key] - start for key in keys if row[key] is not None}

    def player(row: Json) -> Json:
        states = {k: [v[i] for i in kept] for k, v in row.items() if isinstance(v, list)}
        return row | states | {"name": NAMES[int(row["steamid"]) - 1]}

    def within(rows: list[Json]) -> list[Json]:
        return [moved(row, "tick") for row in rows if start <= row["tick"] <= end]

    # Those in the air or still burning: a smoke thrown before the cut stands in it.
    grenades = [
        moved(g, "throw_tick", "detonate_tick", "end_tick")
        | {"id": number, "path": g["path"] | {"ticks": [t - start for t in g["path"]["ticks"]]}}
        for number, g in enumerate(
            (
                g
                for g in replay["grenades"]
                if g["throw_tick"] <= end
                and max(g["end_tick"] or 0, g["detonate_tick"] or 0, g["path"]["ticks"][-1]) > start
            ),
            1,
        )
    ]
    return replay | {
        "match_id": "sample",
        "start_tick": 0,
        # Before the cut, hence negative: the round's clock is counted from it.
        "freeze_end_tick": replay["freeze_end_tick"] - start,
        "end_tick": end - start,
        "ticks": [replay["ticks"][i] - start for i in kept],
        "players": [player(p) for p in replay["players"]],
        # Those before the cut too, at negative ticks: without them, who is left cannot be counted.
        "kills": [moved(k, "tick") for k in replay["kills"] if k["tick"] <= end],
        "grenades": grenades,
        "blinds": within(replay["blinds"]),
        # The bomb is not drawn until someone picks it up: where it lay is not in the cut.
        "bomb": {"events": within(replay["bomb"]["events"]), "planted_at": None},
        # The page says nothing of the chances of winning.
        "winprob": None,
    }


def main() -> None:
    sample = cut(build_replays(fixtures.read(FIXTURE))[ROUND])
    OUT.write_text(json.dumps(sample, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    print(OUT.name, OUT.stat().st_size, "bytes,", len(sample["ticks"]), "samples")


if __name__ == "__main__":
    main()
