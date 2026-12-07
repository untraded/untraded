# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The FACEIT extension's settings."""

from __future__ import annotations

import pytest

from untraded_api.settings import Settings


def test_links_are_off_unless_turned_on(monkeypatch: pytest.MonkeyPatch) -> None:
    for value, expected in ((None, False), ("", False), ("off", False), (" ON ", True)):
        monkeypatch.delenv("UNTRADED_FACEIT_LINKS", raising=False)
        if value is not None:
            monkeypatch.setenv("UNTRADED_FACEIT_LINKS", value)
        assert Settings.from_env().faceit_links is expected
    monkeypatch.setenv("UNTRADED_FACEIT_LINKS", "yes")
    with pytest.raises(ValueError, match="UNTRADED_FACEIT_LINKS"):
        Settings.from_env()


def test_the_install_pages_are_https(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNTRADED_EXTENSION_FIREFOX_URL", "https://addons.example/x")
    monkeypatch.setenv("UNTRADED_EXTENSION_CHROME_URL", "")
    found = Settings.from_env()
    assert found.extension_firefox_url == "https://addons.example/x"
    assert found.extension_chrome_url is None
    monkeypatch.setenv("UNTRADED_EXTENSION_CHROME_URL", "javascript:alert(1)")
    with pytest.raises(ValueError, match="UNTRADED_EXTENSION_CHROME_URL"):
        Settings.from_env()
