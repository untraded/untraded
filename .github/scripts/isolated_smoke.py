# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The worker's child processes (`untraded_worker.isolated`) in its own container: its user, its
memory limit, its architecture. Run by stack-smoke.sh, beside a copy of a fixture of
packages/untraded-py/tests/fixtures.

A failure here is one every match would meet: images.yml then keeps the images from becoming
`main`. Reading a real demo is not covered, as the repository has none."""

from __future__ import annotations

import json
import logging
import os
import platform
import sys
import time
from pathlib import Path
from typing import Any, NoReturn

from untraded import fixtures
from untraded.parsing import CanonicalMatch
from untraded_worker.isolated import IsolatedAnalysis, IsolatedParse, ParseError, server_name

HERE = Path(__file__).resolve().parent
SECRETS = ("UNTRADED_DATABASE_URL", "UNTRADED_SECRET_KEY")
TIMEOUT = 300.0


def tell_environment(path: Path, **_: Any) -> NoReturn:
    """In the child, which imports it by name: what it sees comes back as its error."""
    raise ValueError(json.dumps(sorted(os.environ)))


def failure(call: Any, *arguments: Any) -> str:
    """The first line of the error the child reports."""
    try:
        call(*arguments)
    except ParseError as error:
        said = str(error).splitlines()[0]
        if " failed: " not in said:
            sys.exit(f"the child did not report its error: {error}")
        return said
    sys.exit("the child reported no error")


def main() -> None:
    logging.basicConfig()  # what the worker logs of its children
    not_a_demo = HERE / "not-a-demo.dem"
    not_a_demo.write_bytes(b"not a demo\n" * 100)
    print("a file that is not a demo:", failure(server_name, not_a_demo))

    import isolated_smoke  # under its own name: `__main__` is another module in the child

    given = [name for name in SECRETS if os.environ.get(name)]
    if given != list(SECRETS):
        sys.exit(f"run this with the worker's environment: only {given} are set")
    tell = IsolatedParse(isolated_smoke.tell_environment, timeout=TIMEOUT)
    seen = json.loads(failure(tell, not_a_demo).partition("ValueError: ")[2])
    if leaked := [name for name in seen if name.startswith(("UNTRADED_", "FACEIT_", "PG"))]:
        sys.exit(f"the child sees {leaked}")
    print("the child's environment:", ", ".join(seen))

    canonical = CanonicalMatch(**fixtures.read(HERE / "fixture"))
    start = time.monotonic()
    analysed = IsolatedAnalysis(timeout=TIMEOUT)(canonical)
    rounds = set(canonical.round["round"])
    if analysed.analysis.values.is_empty():
        sys.exit("the analysis has no values")
    if not analysed.replays or set(analysed.replays) != rounds:
        sys.exit(f"replays of {sorted(analysed.replays or {})}, not of the rounds {sorted(rounds)}")
    print(
        f"{platform.machine()}: {analysed.analysis.values.height} values and "
        f"{len(analysed.replays)} replays in {time.monotonic() - start:.1f} s"
    )


if __name__ == "__main__":
    main()
