# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The site shows the demo team's review in French from a copy of its texts: the copy is the
library's (`untraded demo texts`)."""

from __future__ import annotations

import json
from pathlib import Path

from untraded import demo_team

WEB_TEXTS = Path(__file__).parents[3] / "apps/web/src/lib/demo-review-fr.json"


def test_the_sites_french_is_the_demo_teams() -> None:
    written = json.loads(WEB_TEXTS.read_text(encoding="utf-8"))
    assert written == demo_team.translations(), (
        "run `uv run untraded demo texts --out apps/web/src/lib/demo-review-fr.json`"
    )


def test_the_site_translates_the_demo_teams_pages() -> None:
    source = (WEB_TEXTS.parent / "demo-review.ts").read_text(encoding="utf-8")
    assert f'DEMO_TEAM_SLUG = "{demo_team.TEAM_SLUG}"' in source
