# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The CLA check against a fake GitHub API."""

from __future__ import annotations

import base64
import importlib.util
import json
import re
from pathlib import Path
from typing import Any

import pytest

SCRIPT = Path(__file__).parents[1] / "cla.py"
_spec = importlib.util.spec_from_file_location("cla", SCRIPT)
assert _spec is not None
assert _spec.loader is not None
cla = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cla)

MAINTAINER = {"id": 190758166, "login": "GirardotN"}
DEPENDABOT = {"id": 49699333, "login": "dependabot[bot]"}
ANN = {"id": 11, "login": "ann"}
BOB = {"id": 22, "login": "bob"}
HEAD = "a" * 40


def commit(author: Any, message: str = "fix", sha: str = HEAD) -> dict[str, Any]:
    return {"sha": sha, "author": author, "commit": {"message": message}}


class GitHub:
    """One pull request, its comments and statuses, and the file of signatures."""

    def __init__(self, opener: dict[str, Any], *commits: dict[str, Any]) -> None:
        self.commits = list(commits)
        self.pull = {
            "number": 7,
            "state": "open",
            "user": opener,
            "head": {"sha": HEAD},
            "commits": len(commits),
        }
        self.comments: list[dict[str, Any]] = []
        self.statuses: list[tuple[str, str]] = []
        self.file: dict[str, Any] | None = {"signedContributors": []}
        self.version = 0
        self.conflicts = 0
        self.fails = ""
        self.writes: list[str] = []

    def __call__(self, method: str, path: str, body: Any = None) -> Any:
        if self.fails and self.fails in path:
            raise cla.ApiError(503, method, path)
        if method != "GET":
            self.writes.append(f"{method} {path}")
        route = path.removeprefix("/repos/o/r").split("?")[0]
        first = "page=" not in path or path.endswith("&page=1")
        if route == "/pulls":
            return [self.pull] if first and self.pull["state"] == "open" else []
        if route == "/pulls/7":
            return self.pull
        if route == "/pulls/7/commits":
            page = int(path.rsplit("=", 1)[1])
            return self.commits[100 * (page - 1) : 100 * page]
        if route == "/commits":
            return [{"sha": "c1a"}]
        if route == f"/contents/{cla.SIGNATURES}":
            return self._file(method, body)
        if route == "/issues/7/comments":
            if method == "GET":
                return self.comments if first else []
            self.comments.append(
                {"id": len(self.comments), "user": {"login": cla.OURS}, "body": body["body"]}
            )
            return None
        if method == "PATCH":
            self.comments[int(route.rsplit("/", 1)[1])]["body"] = body["body"]
            return None
        assert route == f"/statuses/{HEAD}"
        assert body["context"] == "cla"
        assert len(body["description"]) <= 140  # GitHub's limit
        self.statuses.append((body["state"], body["description"]))
        return None

    def _file(self, method: str, body: Any) -> Any:
        if method == "GET":
            if self.file is None:
                raise cla.ApiError(404, method, "")
            content = base64.encodebytes(json.dumps(self.file).encode()).decode()
            return {"content": content, "sha": f"v{self.version}"}
        assert body["branch"] == "cla-signatures"
        if self.conflicts:  # someone else signed in between
            self.conflicts -= 1
            self.version += 1
            assert self.file is not None
            self.file["signedContributors"].append({"id": 1000 + self.version})
            raise cla.ApiError(409, method, "")
        assert body.get("sha") == (None if self.file is None else f"v{self.version}")
        self.version += 1
        self.file = json.loads(base64.b64decode(body["content"]))
        return None

    @property
    def signed(self) -> list[int]:
        return [] if self.file is None else [s["id"] for s in self.file["signedContributors"]]

    @property
    def state(self) -> str:
        return self.statuses[-1][0]

    def after_ci(self, sha: str = HEAD) -> None:
        cla.after_ci(cla.Cla(self, "o/r"), {"workflow_run": {"head_sha": sha}})

    def says(self, user: dict[str, Any], body: str, *, issue: bool = False) -> None:
        event = {
            "issue": {"number": 7} | ({} if issue else {"pull_request": {}}),
            "comment": {"id": 5, "user": user, "body": body, "created_at": "2026-12-27T10:00:00Z"},
            "repository": {"id": 99},
        }
        cla.after_comment(cla.Cla(self, "o/r"), event)


def test_a_first_contributor_is_asked_once_then_signs() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.after_ci()
    hub.after_ci()
    assert hub.state == "failure"
    assert len(hub.comments) == 1
    assert "`ann`" in hub.comments[0]["body"]
    assert cla.PHRASE in hub.comments[0]["body"]

    hub.says(ANN, f"{cla.PHRASE}\r\n")
    assert hub.state == "success"
    assert hub.file == {
        "signedContributors": [
            {
                "name": "ann",
                "id": 11,
                "comment_id": 5,
                "created_at": "2026-12-27T10:00:00Z",
                "repoId": 99,
                "pullRequestNo": 7,
                "cla": "c1a",
            }
        ]
    }
    assert len(hub.comments) == 1
    assert "has signed" in hub.comments[0]["body"]

    hub.says(ANN, cla.PHRASE)
    assert hub.signed == [11]


def test_the_maintainers_and_dependabot_sign_nothing_and_get_no_comment() -> None:
    for who in (MAINTAINER, DEPENDABOT):
        hub = GitHub(who, commit(who))
        hub.after_ci()
        assert hub.state == "success"
        assert hub.comments == []


def test_a_signature_of_the_former_action_holds() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.file = {"signedContributors": [{"name": "ann-before", "id": 11, "pullRequestNo": 2}]}
    hub.after_ci()
    assert hub.state == "success"


def test_everyone_signs_for_themselves() -> None:
    hub = GitHub(ANN, commit(ANN, sha="b" * 40), commit(BOB))
    hub.says(ANN, cla.PHRASE)
    assert hub.state == "failure"
    assert "`bob`" in hub.comments[0]["body"]
    assert "`ann`" not in hub.comments[0]["body"]
    hub.says({"id": 33, "login": "passer-by"}, cla.PHRASE)
    assert hub.signed == [11]
    hub.says(BOB, cla.PHRASE)
    assert hub.state == "success"


def test_a_commit_in_a_maintainers_name_does_not_exempt_who_opened_it() -> None:
    hub = GitHub(ANN, commit(MAINTAINER))
    hub.after_ci()
    assert hub.state == "failure"
    assert "`ann`" in hub.comments[0]["body"]


def test_co_authors_sign_too() -> None:
    known = "feat: x\n\nCo-authored-by: Bob <22+bob@users.noreply.github.com>"
    hub = GitHub(ANN, commit(ANN, known))
    hub.file = {"signedContributors": [{"id": 11}]}
    hub.after_ci()
    assert hub.state == "failure"
    assert "`bob`" in hub.comments[0]["body"]
    hub.says(BOB, cla.PHRASE)
    assert hub.state == "success"

    hub.commits = [commit(ANN, "x\n\nco-authored-by: @everyone <someone@example.org>")]
    hub.after_ci()
    assert hub.state == "failure"
    assert "everyone" not in hub.comments[0]["body"]
    assert "example.org" not in hub.comments[0]["body"]


def test_a_commit_without_an_account_is_not_green() -> None:
    nobody: tuple[Any, ...] = (None, {})
    for author in nobody:
        hub = GitHub(MAINTAINER, commit(author))
        hub.after_ci()
        assert hub.state == "failure"
        assert HEAD[:8] in hub.comments[0]["body"]


def test_only_the_exact_sentence_signs() -> None:
    for said in (f"> {cla.PHRASE}", f"{cla.PHRASE}?", f"I will not say: {cla.PHRASE}", "$(id)"):
        hub = GitHub(ANN, commit(ANN))
        hub.says(ANN, said)
        assert hub.signed == []
        assert hub.writes == []


def test_a_comment_on_an_issue_or_a_closed_pull_request_does_nothing() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.says(ANN, cla.PHRASE, issue=True)
    hub.pull["state"] = "closed"
    hub.says(ANN, cla.PHRASE)
    hub.after_ci()
    assert hub.writes == []


def test_recheck_signs_nothing() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.says(BOB, " recheck ")
    assert hub.state == "failure"
    assert hub.signed == []


def test_two_signatures_at_once_are_both_kept() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.conflicts = 2
    hub.says(ANN, cla.PHRASE)
    assert hub.signed == [1001, 1002, 11]
    hub = GitHub(ANN, commit(ANN))
    hub.conflicts = cla.TRIES
    with pytest.raises(cla.ApiError):
        hub.says(ANN, cla.PHRASE)
    assert 11 not in hub.signed


def test_the_first_signature_makes_the_file() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.file = None
    hub.after_ci()
    assert hub.state == "failure"
    hub.says(ANN, cla.PHRASE)
    assert hub.signed == [11]


@pytest.mark.parametrize("where", ["/contents/", "/commits?", "/comments"])
def test_an_api_that_fails_is_not_green(where: str) -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.fails = where
    with pytest.raises(cla.ApiError):
        hub.after_ci()
    assert hub.state == "error"


def test_a_damaged_file_of_signatures_is_not_green() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.file = {}
    with pytest.raises(ValueError, match="not a list"):
        hub.after_ci()
    assert hub.state == "error"


def test_commits_that_cannot_all_be_read_are_not_green() -> None:
    many = [commit(MAINTAINER, sha=f"{i:040d}") for i in range(149)]
    hub = GitHub(MAINTAINER, *many, commit(MAINTAINER))
    hub.after_ci()  # two pages
    assert hub.state == "success"

    hub.pull["commits"] = 251
    with pytest.raises(cla.IncompleteError):
        hub.after_ci()
    assert hub.state == "error"

    moved = GitHub(MAINTAINER, commit(MAINTAINER, sha="b" * 40))
    with pytest.raises(cla.IncompleteError):
        moved.after_ci()
    assert moved.state == "error"


def test_a_commit_that_is_no_longer_the_last_one_is_left_alone() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.after_ci("d" * 40)
    assert hub.writes == []


def test_the_sentence_is_the_one_of_the_agreement() -> None:
    root = SCRIPT.parents[2]
    assert f"> {cla.PHRASE}\n" in (root / "CLA.md").read_text(encoding="utf-8")


def test_the_workflow_never_runs_what_a_pull_request_brings() -> None:
    text = (SCRIPT.parents[1] / "workflows/cla.yml").read_text(encoding="utf-8")
    code = "\n".join(line.split(" #")[0] for line in text.splitlines() if "# " not in line[:4])
    assert "pull_request_target" not in code
    assert not re.search(r"head_sha|head_ref|head\.|comment\.body[^,]*\}\}", code)
    assert code.count("ref: ${{ github.event.repository.default_branch }}") == 2
    assert code.count("persist-credentials: false") == 2
