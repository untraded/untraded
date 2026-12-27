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


def test_the_demo_hosts_are_whole_names(monkeypatch: pytest.MonkeyPatch) -> None:
    name = "UNTRADED_FACEIT_DEMO_HOSTS"
    monkeypatch.delenv(name, raising=False)
    assert Settings.from_env().faceit_demo_hosts == frozenset()
    monkeypatch.setenv(name, " , ")
    assert Settings.from_env().faceit_demo_hosts == frozenset()
    monkeypatch.setenv(name, "a-1.example.com, B.Example.com,")
    assert Settings.from_env().faceit_demo_hosts == {"a-1.example.com", "b.example.com"}
    bucket = "demos-x-faceit-cdn.s3.example-001.backblazeb2.com"
    monkeypatch.setenv(name, bucket)
    assert Settings.from_env().faceit_demo_hosts == {bucket}
    for wrong in (
        "*.example.com",
        ".example.com",
        "https://a.example.com",
        "a.example.com/x",
        "a.example.com:443",
        "example",
        "127.0.0.1",
        "a.example.com b.example.com",
        # Everyone's buckets.
        "backblazeb2.com",
        "s3.example-001.backblazeb2.com",
        "f001.backblazeb2.com",
    ):
        monkeypatch.setenv(name, wrong)
        with pytest.raises(ValueError, match=name):
            Settings.from_env()
