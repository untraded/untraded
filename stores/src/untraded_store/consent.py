# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What each version of the consent text says, for what the API and the worker may only do for
those who agreed to a text that says it.

The version that counts is the one the player agreed to last (`consent_current.text_version`), not
the instance's of now (`UNTRADED_CONSENT_VERSION`): nothing starts before they agreed to it.

An instance may have a text of its own, under a version of its own: it is taken as saying what
docs/self-hosting.md asks of such a text."""

from __future__ import annotations

TEXTS = ("1", "2", "3")
"""The versions of this repository's text (`apps/web/messages`, `consent.v<version>`; a test keeps
the two in step)."""

TELL_OF_FACEIT = ("3",)
"""Those that say FACEIT is asked about the player's matches: the matches' date and statistics, the
players' ELO, the list of the player's matches of the last month. A new text that says it is added
here."""


def tells_of_faceit(version: str) -> bool:
    """Whether FACEIT may be asked about the matches of someone who agreed to this version."""
    return version in TELL_OF_FACEIT or version not in TEXTS


def tells_of_faceit_sql(version: str) -> str:
    """The same as a SQL condition; `version` is a SQL expression (trusted, never input)."""

    def listed(versions: tuple[str, ...]) -> str:
        return ", ".join(f"'{v}'" for v in versions)

    return f"({version} IN ({listed(TELL_OF_FACEIT)}) OR {version} NOT IN ({listed(TEXTS)}))"
