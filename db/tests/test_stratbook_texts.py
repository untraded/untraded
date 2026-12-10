# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What a stratbook's `setpos` and link may be (migration 0029), without a database: the two
patterns are read from the migration and tried here; the tests against PostgreSQL try the
functions themselves (`apps/api/tests/test_team_stratbook.py`). The patterns use nothing
PostgreSQL and Python read differently (classes, counts, groups, anchors)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from untraded_db import MIGRATIONS

ROOT = Path(__file__).parents[2]
SQL = (MIGRATIONS / "versions" / "0029_team_stratbook.sql").read_text(encoding="utf-8")


def pattern(function: str) -> re.Pattern[str]:
    """The pattern of the SQL function `function`, the one string its body matches with `~`."""
    body = SQL[SQL.index(f"CREATE FUNCTION {function}(") :]
    body = body[: body.index("$$;")]
    [found] = re.findall(r"t ~\s+'([^']+)'", body)
    assert (found[0], found[-1]) == ("^", "$")
    # PostgreSQL's `$` is the end of the text; Python's would also match before a last line feed.
    return re.compile(found[:-1] + r"\Z")


SETPOS = pattern("team_stratbook_setpos_ok")
URL = pattern("team_stratbook_url_ok")


@pytest.mark.parametrize(
    "command",
    [
        "setpos 1296.000000 -352.000000 -103.968750; setang -5.000000 90.000000 0.000000",
        "setpos 1 2 3; setang 4 5",
        "setpos -1 -2 -3; setang -4 -5 -6",
    ],
)
def test_a_setpos_command_is_kept(command: str) -> None:
    assert SETPOS.match(command)


@pytest.mark.parametrize(
    "command",
    [
        "",
        "setpos 1 2 3",
        "setang 1 2",
        "setpos 1 2 3; setang 4 5; quit",
        "setpos 1 2 3; setang 4 5;",
        "setpos 1 2 3; setang 4 5 6 7",
        "setpos 1 2; setang 4 5",
        "setpos a b c; setang 4 5",
        "setpos 1 2 3; setang 4 5\n",
        "setpos 1 2 3; setang 4 5\nquit",
        "setpos 1 2 3;setang 4 5",  # stored with one space after the `;`
        "setpos  1 2 3; setang 4 5",
        "setpos 1e9 2 3; setang 4 5",
        "setpos 1234567 2 3; setang 4 5",
        "setpos 1. 2 3; setang 4 5",
        "setpos +1 2 3; setang 4 5",
        "setpos 1 2 3; setang 4 5 ",
        " setpos 1 2 3; setang 4 5",
        'setpos 1 2 3; setang 4 5"',
        "setpos 1 2 3; bind x quit",
        "SETPOS 1 2 3; SETANG 4 5",
        "setpos_exact 1 2 3; setang_exact 4 5",
        "setpos \uff11 2 3; setang 4 5",  # a full-width digit
    ],
)
def test_anything_but_the_command_is_refused(command: str) -> None:
    assert not SETPOS.match(command)


@pytest.mark.parametrize(
    "address",
    [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s",
        "https://youtu.be/abc_DEF-123?si=x",
        "https://example.com",
        "https://example.com/",
        "https://example.com:8443/a/b.mp4#t=3",
        "https://example.com?x=1",
        "https://xn--bcher-kva.example/%C3%A9",
        "https://clips.twitch.tv/Some-Clip~1",
    ],
)
def test_an_https_address_is_kept(address: str) -> None:
    assert URL.match(address)


@pytest.mark.parametrize(
    "address",
    [
        "",
        "https://",
        "http://example.com",
        "HTTPS://example.com",
        "javascript:alert(1)",
        "data:text/html,x",
        "//example.com",
        "example.com",
        " https://example.com",
        "https://example.com ",
        "https://exa mple.com",
        "https://example.com/a b",
        "https://example.com/\n",
        "https://example.com/\njavascript:alert(1)",
        'https://example.com/"onmouseover="x',
        "https://example.com/'x",
        "https://example.com/<script>",
        "https://example.com/a\\b",
        "https://example.com/`x`",
        "https://user@example.com/",
        "https://user:pass@example.com/",
        "https://example.com@evil.example/",
        "https://[::1]/",
        "https://-example.com/",
        "https://example.com-/",
        "https://example.com:abc/",
        "https://example.com/é",
        "https://bücher.example/",
        "https://example.com/‮",
        "https:///example.com",
        "https:/example.com",
    ],
)
def test_anything_but_an_https_address_is_refused(address: str) -> None:
    assert not URL.match(address)


def test_the_stratbook_covers_the_maps_with_a_radar() -> None:
    body = SQL[SQL.index("CREATE FUNCTION team_stratbook_maps(") :]
    maps = re.findall(r"'(de_[a-z0-9_]+)'", body[: body.index("$$;")])
    radars = {p.stem for p in (ROOT / "apps" / "web" / "public" / "radars").glob("*.svg")}
    # A map with two floors has a second drawing (`_lower`), not a second name.
    assert sorted(maps) == sorted(r for r in radars if not r.endswith("_lower"))
    assert len(set(maps)) == len(maps)
