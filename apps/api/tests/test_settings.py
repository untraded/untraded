# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Settings read from the environment, without a database."""

from __future__ import annotations

import pytest

from untraded_api.settings import worker_min_free


@pytest.mark.parametrize(
    ("value", "expected"),
    [(None, 5_000_000_000), ("", 5_000_000_000), (" 8 ", 8_000_000_000), ("0", 0)],
)
def test_the_workers_threshold_is_read_as_the_worker_reads_it(
    value: str | None, expected: int
) -> None:
    assert worker_min_free(value) == expected


@pytest.mark.parametrize("value", ["-1", "nan", "inf"])
def test_a_wrong_workers_threshold_stops_the_api(value: str) -> None:
    with pytest.raises(ValueError, match="UNTRADED_WORKER_MIN_FREE_GB"):
        worker_min_free(value)
