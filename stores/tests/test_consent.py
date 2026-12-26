# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The versions of the consent text (`untraded_store.consent`)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from untraded_store.consent import TELL_OF_FACEIT, TEXTS, tells_of_faceit, tells_of_faceit_sql

MESSAGES = Path(__file__).parents[2] / "apps" / "web" / "messages"


@pytest.mark.parametrize("language", ["en", "fr"])
def test_every_text_of_the_site_is_listed(language: str) -> None:
    """A new text fails here until someone says whether it tells of FACEIT."""
    texts = json.loads((MESSAGES / f"{language}.json").read_text(encoding="utf-8"))["consent"]
    versions = {name[1:] for name in texts if name[0] == "v" and name[1:].isdigit()}
    assert versions <= set(TEXTS)
    assert set(TELL_OF_FACEIT) <= set(TEXTS)
    for version in versions:
        first, second = (json.dumps(texts[f"v{version}"][s]) for s in ("s1", "s2"))
        assert tells_of_faceit(version) == ("ELO" in first + second)


def test_what_tells_of_faceit() -> None:
    assert [v for v in TEXTS if tells_of_faceit(v)] == ["3"]
    # An instance's own text: docs/self-hosting.md asks it to say so.
    assert tells_of_faceit("club-1")
    assert tells_of_faceit_sql("c.v") == "(c.v IN ('3') OR c.v NOT IN ('1', '2', '3'))"
