# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The message a team's matches make in its Discord channel."""

from __future__ import annotations

import json
import uuid
from typing import Any

from untraded_worker.discord_message import COLOR, MatchReport, Tally, build, map_name

ONE = MatchReport(
    match_id=uuid.UUID(int=1),
    map="de_mirage",
    ours=13,
    theirs=9,
    ct=Tally(8, 12),
    t=Tally(5, 10),
    post_plants=Tally(5, 7),
    retakes=Tally(1, 4),
    trades=Tally(14, 52),
    to_review=3,
)
TWO = MatchReport(match_id=uuid.UUID(int=2), map="de_dust2", ours=7, theirs=13, ct=Tally(3, 8))
SITE = "https://untraded.example"


def fields(payload: dict[str, Any]) -> dict[str, str]:
    (embed,) = payload["embeds"]
    return {f["name"]: f["value"] for f in embed["fields"]}


def test_a_match_is_a_summary_with_a_link() -> None:
    payload = build("Team One", "team-one", "fr", [ONE], SITE)
    (embed,) = payload["embeds"]
    assert embed["title"] == "Victoire 13\u20139 \u00b7 Mirage"
    assert embed["url"] == f"{SITE}/teams/team-one/matches/{ONE.match_id}"
    assert embed["color"] == COLOR == 0xD9B44A
    assert "Team One" in embed["description"]
    assert fields(payload) == {
        "Côté fort": "CT \u00b7 8/12 rounds",
        "Côté faible": "T \u00b7 5/10 rounds",
        "Post-plants gagnés": "5/7",
        "Retakes gagnés": "1/4",
        "Morts tradées": "14/52 (27 %)",
        "Rounds à revoir": "3",
    }


def test_the_message_follows_the_links_language() -> None:
    payload = build("Team One", "team-one", "en", [ONE], SITE)
    assert payload["embeds"][0]["title"] == "Win 13\u20139 \u00b7 Mirage"
    assert set(fields(payload)) == {
        "Strong side",
        "Weak side",
        "Post-plants won",
        "Retakes won",
        "Deaths traded",
        "Rounds to review",
    }


def test_without_a_site_address_the_message_has_no_link() -> None:
    payload = build("Team One", "team-one", "en", [ONE], None)
    assert "url" not in payload["embeds"][0]
    assert "http" not in json.dumps(payload)


def test_an_evening_is_one_message_for_its_matches() -> None:
    payload = build("Team One", "team-one", "fr", [ONE, TWO], SITE)
    (embed,) = payload["embeds"]
    assert embed["title"] == "2 matchs ce soir \u00b7 1 V \u00b7 1 D \u00b7 0 N"
    lines = embed["description"].splitlines()
    assert lines[1] == (
        f"\u2022 [Victoire 13\u20139 \u00b7 Mirage]({SITE}/teams/team-one/matches/{ONE.match_id})"
    )
    assert lines[2].startswith("\u2022 [Défaite 7\u201313 \u00b7 Dust2](")
    # The numbers add up over the matches: 8 + 3 rounds won as CT, of 12 + 8.
    assert fields(payload)["Côté fort"] == "CT \u00b7 11/20 rounds"
    assert fields(payload)["Rounds à revoir"] == "3"


def test_a_long_evening_lists_ten_matches_and_counts_them_all() -> None:
    payload = build("Team One", "team-one", "en", [ONE] * 12, None)
    lines = payload["embeds"][0]["description"].splitlines()
    assert len(lines) == 1 + 10 + 1
    assert lines[-1] == "\u2026 and 2 more"
    assert fields(payload)["Rounds to review"] == "36"


def test_sides_without_a_stronger_one_and_numbers_without_a_case() -> None:
    even = MatchReport(uuid.UUID(int=3), "de_nuke", 12, 12, ct=Tally(6, 12), t=Tally(6, 12))
    assert fields(build("T", "team", "en", [even], None)) == {
        "Sides": "CT 6/12 \u00b7 T 6/12",
        "Rounds to review": "0",
    }
    assert build("T", "team", "en", [even], None)["embeds"][0]["title"].startswith("Tie 12")


def test_the_teams_name_cannot_format_mention_or_link() -> None:
    name = "@everyone **x** [a](https://evil.example) <@1>\n# big"
    payload = build(name, "team-one", "en", [ONE], SITE)
    text = payload["embeds"][0]["description"].splitlines()[0]
    assert "@everyone" not in text
    assert "**" not in text
    assert "](" not in text
    assert "<@1" not in text
    assert "\n" not in text


def test_a_map_name_comes_from_a_maps_id_only() -> None:
    assert map_name("de_dust2") == "Dust2"
    assert map_name("de_ancient_night") == "Ancient Night"
    assert map_name(None) == "?"
    assert map_name("[x](https://evil.example)") == "?"
    assert map_name("de_@everyone") == "?"
