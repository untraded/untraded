# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The message a team's matches make in its Discord channel: one embed, in French or English.

It holds the team's numbers only: the map and the score, the side it won most on and the one it
won least on, three tactical numbers (post-plants and retakes won, deaths traded), how many
rounds are worth watching again, and a link to the match on the site. No player is ever named,
of the team or of the other side, and neither is the other team: an erased account has nothing
to take back from a channel. The only free text is the team's own name, escaped.

"Rounds to review" are the rounds lost after the plant that the numbers favoured: a post-plant
lost with at least as many players alive as the other side at the plant, a retake lost with more.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from untraded_store.discord import escape

COLOR = 0xD9B44A
"""The bar of the embed: the brand's yellow."""
MAP = re.compile(r"[a-z]{2}_([a-z0-9]+(?:_[a-z0-9]+)*)", re.ASCII)
MAX_LINES = 10
"""Matches listed in an evening's message; the numbers still count them all."""


@dataclass(frozen=True)
class Tally:
    won: int = 0
    of: int = 0

    def __add__(self, other: Tally) -> Tally:
        return Tally(self.won + other.won, self.of + other.of)

    @property
    def rate(self) -> float:
        return self.won / self.of if self.of else 0.0


@dataclass(frozen=True)
class MatchReport:
    """One match, from the team's side."""

    match_id: uuid.UUID
    map: str | None
    ours: int
    theirs: int
    ct: Tally = Tally()
    """Rounds played as CT, and won."""
    t: Tally = Tally()
    post_plants: Tally = Tally()
    retakes: Tally = Tally()
    trades: Tally = Tally()
    """The team's deaths, and those traded."""
    to_review: int = 0


TEXTS: dict[str, dict[str, str]] = {
    "fr": {
        "win": "Victoire",
        "loss": "Défaite",
        "tie": "Égalité",
        "report": "Rapport d'équipe de {team}",
        "evening": "{count} matchs ce soir",
        "record": "{wins} V · {losses} D · {ties} N",
        "more": "… et {count} de plus",
        "strong": "Côté fort",
        "weak": "Côté faible",
        "sides": "Côtés",
        "side": "{side} · {won}/{of} rounds",
        "post_plants": "Post-plants gagnés",
        "retakes": "Retakes gagnés",
        "trades": "Morts tradées",
        "to_review": "Rounds à revoir",
        "open": "Ouvrir la review",
        "footer": "À revoir : rounds perdus après la pose sans infériorité numérique.",
    },
    "en": {
        "win": "Win",
        "loss": "Loss",
        "tie": "Tie",
        "report": "{team}'s team report",
        "evening": "{count} matches tonight",
        "record": "{wins} W · {losses} L · {ties} T",
        "more": "… and {count} more",
        "strong": "Strong side",
        "weak": "Weak side",
        "sides": "Sides",
        "side": "{side} · {won}/{of} rounds",
        "post_plants": "Post-plants won",
        "retakes": "Retakes won",
        "trades": "Deaths traded",
        "to_review": "Rounds to review",
        "open": "Open the review",
        "footer": "To review: rounds lost after the plant without being outnumbered.",
    },
}


def map_name(map_id: str | None) -> str:
    """`de_dust2` as `Dust2`; anything that is not a map's id (it comes from the demo) as `?`."""
    found = MAP.fullmatch(map_id or "")
    return found[1].replace("_", " ").title() if found else "?"


def review_url(site_url: str | None, slug: str, match_id: uuid.UUID) -> str | None:
    """The match in the team's space on the site, or None when the instance has no address."""
    return f"{site_url}/teams/{slug}/matches/{match_id}" if site_url else None


def _result(report: MatchReport) -> str:
    if report.ours == report.theirs:
        return "tie"
    return "win" if report.ours > report.theirs else "loss"


def _headline(texts: dict[str, str], report: MatchReport) -> str:
    return f"{texts[_result(report)]} {report.ours}\u2013{report.theirs} · {map_name(report.map)}"


def _ratio(tally: Tally, *, percent: bool = False) -> str:
    text = f"{tally.won}/{tally.of}"
    return f"{text} ({round(100 * tally.rate)} %)" if percent else text


def _fields(texts: dict[str, str], reports: Sequence[MatchReport]) -> list[dict[str, Any]]:
    ct = sum((r.ct for r in reports), Tally())
    t = sum((r.t for r in reports), Tally())
    fields: list[tuple[str, str]] = []

    def side(name: str, tally: Tally) -> str:
        return texts["side"].format(side=name, won=tally.won, of=tally.of)

    if ct.of and t.of and ct.rate != t.rate:
        strong, weak = (("CT", ct), ("T", t)) if ct.rate > t.rate else (("T", t), ("CT", ct))
        fields += [(texts["strong"], side(*strong)), (texts["weak"], side(*weak))]
    elif ct.of or t.of:
        both = " · ".join(f"{name} {_ratio(tally)}" for name, tally in (("CT", ct), ("T", t)))
        fields.append((texts["sides"], both))
    for key, percent in (("post_plants", False), ("retakes", False), ("trades", True)):
        tally = sum((getattr(r, key) for r in reports), Tally())
        if tally.of:
            fields.append((texts[key], _ratio(tally, percent=percent)))
    fields.append((texts["to_review"], str(sum(r.to_review for r in reports))))
    return [{"name": name, "value": value, "inline": True} for name, value in fields]


def build(
    team_name: str,
    slug: str,
    locale: str,
    reports: Sequence[MatchReport],
    site_url: str | None,
) -> dict[str, Any]:
    """The webhook's payload for one match, or for the matches of an evening (oldest first)."""
    if not reports:
        raise ValueError("no match to report")
    texts = TEXTS.get(locale, TEXTS["en"])
    lines = [texts["report"].format(team=escape(team_name))]
    embed: dict[str, Any] = {"color": COLOR, "footer": {"text": texts["footer"]}}
    if len(reports) == 1:
        embed["title"] = _headline(texts, reports[0])
        url = review_url(site_url, slug, reports[0].match_id)
        if url is not None:
            embed["url"] = url
            lines.append(f"[{texts['open']}]({url})")
    else:
        results = [_result(r) for r in reports]
        record = texts["record"].format(
            wins=results.count("win"), losses=results.count("loss"), ties=results.count("tie")
        )
        embed["title"] = f"{texts['evening'].format(count=len(reports))} · {record}"
        for report in reports[:MAX_LINES]:
            url = review_url(site_url, slug, report.match_id)
            headline = _headline(texts, report)
            lines.append(f"• [{headline}]({url})" if url is not None else f"• {headline}")
        if len(reports) > MAX_LINES:
            lines.append(texts["more"].format(count=len(reports) - MAX_LINES))
    embed["description"] = "\n".join(lines)
    embed["fields"] = _fields(texts, reports)
    return {"embeds": [embed]}
