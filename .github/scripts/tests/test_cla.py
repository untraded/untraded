# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The CLA check against a fake GitHub API."""

from __future__ import annotations

import base64
import importlib.util
import json
import re
from collections.abc import Callable
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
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


@pytest.fixture(autouse=True)
def _no_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("time.sleep", lambda _: None)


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
        self.others: list[GitHub] = []
        """Other pull requests, at the same commit."""
        self.comments: list[dict[str, Any]] = [
            {"id": 0, "user": None, "body": "from a deleted account"},
            {"id": 1, "user": ANN, "body": f"{cla.MARKER} not ours"},
        ]
        self.meanwhile: Callable[[], None] | None = None
        """Happens just before a status is written."""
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
        for other in self.others:
            if f"/{other.pull['number']}" in route:
                return other(method, path, body)
        first = "page=" not in path or path.endswith("&page=1")
        if route == "/pulls":
            pulls = [hub.pull for hub in (self, *self.others) if hub.pull["state"] == "open"]
            # The list does not count the commits.
            return [{k: v for k, v in p.items() if k != "commits"} for p in pulls if first]
        number = self.pull["number"]
        if route == f"/pulls/{number}":
            return self.pull
        if route == f"/pulls/{number}/commits":
            page = int(path.rsplit("=", 1)[1])
            return self.commits[100 * (page - 1) : 100 * page]
        if route == "/commits":
            return [{"sha": "c1a"}]
        if route == f"/contents/{cla.SIGNATURES}":
            return self._file(method, body)
        if route == f"/issues/{number}/comments":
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
        if self.meanwhile:
            then, self.meanwhile = self.meanwhile, None
            then()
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
            raise cla.ApiError(409 if self.conflicts % 2 else 422, method, "")
        assert body.get("sha") == (None if self.file is None else f"v{self.version}")
        self.version += 1
        self.file = json.loads(base64.b64decode(body["content"]))
        return None

    @property
    def signed(self) -> list[int]:
        return [] if self.file is None else [s["id"] for s in self.file["signedContributors"]]

    @property
    def ours(self) -> list[str]:
        return [c["body"] for c in self.comments[2:]]

    @property
    def state(self) -> str:
        return self.statuses[-1][0]

    def after_ci(self, sha: str = HEAD) -> None:
        cla.after_ci(cla.Cla(self, "o/r"), {"workflow_run": {"head_sha": sha}})

    def says(
        self, user: dict[str, Any], body: str, *, issue: bool = False, role: str = "NONE"
    ) -> None:
        event = {
            "issue": {"number": 7, "user": self.pull["user"]}
            | ({} if issue else {"pull_request": {}}),
            "comment": {
                "id": 5,
                "user": user,
                "body": body,
                "created_at": "2026-12-27T10:00:00Z",
                "author_association": role,
            },
            "repository": {"id": 99},
        }
        cla.after_comment(cla.Cla(self, "o/r"), event)


def test_a_first_contributor_is_asked_once_then_signs() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.after_ci()
    hub.after_ci()
    assert hub.state == "failure"
    assert len(hub.ours) == 1
    assert "`ann`" in hub.ours[0]
    assert cla.PHRASE in hub.ours[0]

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
    assert len(hub.ours) == 1
    assert "has signed" in hub.ours[0]

    hub.says(ANN, cla.PHRASE)
    assert hub.signed == [11]


def test_the_maintainers_and_dependabot_sign_nothing_and_get_no_comment() -> None:
    for who in (MAINTAINER, DEPENDABOT):
        hub = GitHub(who, commit(who))
        hub.after_ci()
        assert hub.state == "success"
        assert hub.ours == []


def test_a_signature_of_the_former_action_holds() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.file = {"signedContributors": [{"name": "ann-before", "id": 11, "pullRequestNo": 2}]}
    hub.after_ci()
    assert hub.state == "success"


def test_everyone_signs_for_themselves() -> None:
    hub = GitHub(ANN, commit(ANN, sha="b" * 40), commit(BOB))
    hub.says(ANN, cla.PHRASE)
    assert hub.state == "failure"
    assert "`bob`" in hub.ours[0]
    assert "`ann`" not in hub.ours[0]
    before = list(hub.writes)
    hub.says({"id": 33, "login": "passer-by"}, cla.PHRASE)
    assert hub.signed == [11]
    assert hub.writes == before
    hub.says(BOB, cla.PHRASE)
    assert hub.state == "success"


def test_a_commit_in_a_maintainers_name_does_not_exempt_who_opened_it() -> None:
    hub = GitHub(ANN, commit(MAINTAINER))
    hub.after_ci()
    assert hub.state == "failure"
    assert "`ann`" in hub.ours[0]


def test_co_authors_sign_too() -> None:
    known = "feat: x\n\nCo-authored-by: Bob <22+bob@users.noreply.github.com>"
    hub = GitHub(ANN, commit(ANN, known))
    hub.file = {"signedContributors": [{"id": 11}]}
    hub.after_ci()
    assert hub.state == "failure"
    assert "`bob`" in hub.ours[0]
    hub.says(BOB, cla.PHRASE)
    assert hub.state == "success"

    hub.commits = [commit(ANN, "x\n\nco-authored-by: @everyone <someone@example.org>")]
    hub.after_ci()
    assert hub.state == "failure"
    assert "@everyone" not in hub.ours[0]
    assert "example.org" not in hub.ours[0]

    for line in ("Co-authored-by: Bob", "  Co-authored-by: Bob <bob@example.org>"):
        hub = GitHub(MAINTAINER, commit(MAINTAINER, f"x\n\n{line}"))
        hub.after_ci()
        assert hub.state == "failure"


def test_a_co_authors_line_does_not_rename_an_account() -> None:
    line = "x\n\nCo-authored-by: Ann <11+someone-else@users.noreply.github.com>"
    hub = GitHub(ANN, commit(ANN, line))
    hub.after_ci()
    assert "`ann`" in hub.ours[0]
    assert "someone-else" not in hub.ours[0]


def test_a_commit_without_an_account_is_not_green() -> None:
    nobody: tuple[Any, ...] = (None, {})
    for author in nobody:
        hub = GitHub(MAINTAINER, commit(author))
        hub.after_ci()
        assert hub.state == "failure"
        assert HEAD[:8] in hub.ours[0]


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
    hub.says(ANN, " recheck ")
    assert hub.state == "failure"
    assert hub.signed == []


def test_only_the_opener_and_the_maintainers_ask_for_a_check() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.says(BOB, "recheck", role="CONTRIBUTOR")
    assert hub.writes == []
    for who, role in ((MAINTAINER, "CONTRIBUTOR"), (BOB, "MEMBER")):
        hub.statuses.clear()
        hub.says(who, "recheck", role=role)
        assert hub.state == "failure"


def test_two_pull_requests_at_one_commit_share_its_status() -> None:
    hub = GitHub(MAINTAINER, commit(MAINTAINER))
    other = GitHub(ANN, commit(MAINTAINER))
    other.pull["number"] = 8
    hub.others = [other]
    hub.after_ci()
    assert hub.statuses == [("failure", "The CLA is not signed yet: see the comment")]
    assert hub.ours == []
    assert "`ann`" in other.ours[0]
    other.pull["state"] = "closed"
    hub.after_ci()
    assert hub.state == "success"


def test_a_signature_during_a_check_does_not_leave_it_red() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.meanwhile = lambda: hub.says(ANN, cla.PHRASE)
    hub.after_ci()
    assert [state for state, _ in hub.statuses] == ["success", "failure", "success"]
    assert "has signed" in hub.ours[0]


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


@pytest.mark.parametrize("where", ["/pulls?", "/contents/", "/commits?", "/comments"])
def test_an_api_that_fails_is_not_green(where: str) -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.fails = where
    with pytest.raises(cla.ApiError):
        hub.after_ci()
    assert hub.state == "error"


def test_a_signature_that_could_not_be_kept_is_not_silent() -> None:
    hub = GitHub(ANN, commit(ANN))
    hub.fails = "/contents/"
    with pytest.raises(cla.ApiError):
        hub.says(ANN, cla.PHRASE)
    assert hub.statuses == [("error", "The check failed: post your comment again, or `recheck`")]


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
    hub.after_ci()
    assert hub.state == "failure"
    assert "past the 250th" in hub.ours[0]

    moved = GitHub(MAINTAINER, commit(MAINTAINER, sha="b" * 40))
    with pytest.raises(cla.IncompleteError):
        moved.after_ci()
    assert moved.state == "error"


def test_a_push_during_the_check_does_not_make_the_former_commit_green() -> None:
    hub = GitHub(MAINTAINER, commit(ANN))

    def call(method: str, path: str, body: Any = None) -> Any:
        if path.endswith("/pulls/7"):  # pushed to since the list was read
            return hub.pull | {"head": {"sha": "b" * 40}}
        return hub(method, path, body)

    hub.commits = [commit(MAINTAINER, sha="b" * 40)]
    with pytest.raises(cla.IncompleteError):
        cla.Cla(call, "o/r").check(HEAD)
    assert hub.state == "error"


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


def test_the_script_as_the_workflow_runs_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The real requests, to a server of ours."""
    hub = GitHub(ANN, commit(ANN))
    sent: list[str | None] = []

    class Handler(BaseHTTPRequestHandler):
        def answer(self) -> None:
            sent.append(self.headers["Authorization"])
            size = int(self.headers["Content-Length"] or 0)
            body = json.loads(self.rfile.read(size)) if size else None
            try:
                status, answer = 200, hub(self.command, self.path, body)
            except cla.ApiError as error:
                status, answer = error.status, {"message": "no"}
            data = json.dumps(answer).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = do_PUT = do_PATCH = answer  # noqa: N815

        def log_message(self, *_: Any) -> None:
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        event = tmp_path / "event.json"
        event.write_text(json.dumps({"workflow_run": {"head_sha": HEAD}}), encoding="utf-8")
        monkeypatch.setenv("GITHUB_EVENT_PATH", str(event))
        monkeypatch.setenv("GITHUB_API_URL", f"http://127.0.0.1:{server.server_port}")
        monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
        monkeypatch.setenv("GITHUB_TOKEN", "t0ken")
        hub.file = None  # GitHub answers 404 before the first signature
        assert cla.main(["check"]) == 0
        assert hub.state == "failure"
        assert set(sent) == {"Bearer t0ken"}
        assert capsys.readouterr().out == "checked #7\n"
        hub.fails = "/comments"
        with pytest.raises(cla.ApiError, match="503") as failed:
            cla.main(["check"])
        assert "t0ken" not in str(failed.value)
    finally:
        server.shutdown()
        server.server_close()
    assert cla.main([]) == 2


class Unsteady:
    """GitHub, that answers what `answers` says in turn: a code, or None to cut the connection."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, *answers: int | None) -> None:
        self.answers = list(answers)
        self.asked: list[str] = []
        self.waits: list[float] = []
        monkeypatch.setattr("time.sleep", self.waits.append)
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def answer(self) -> None:
                self.rfile.read(int(self.headers.get("Content-Length", 0)))
                outer.asked.append(self.command)
                code = outer.answers.pop(0)
                if code is None:
                    return  # closed without a word: `RemoteDisconnected`
                self.send_response(code)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"[]")

            do_GET = do_POST = do_PUT = answer  # noqa: N815 (the names http.server calls)

            def log_message(self, *_: Any) -> None:
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        Thread(target=self.server.serve_forever, daemon=True).start()
        self.call = cla.github("t0ken", f"http://127.0.0.1:{self.server.server_port}")

    def __enter__(self) -> Unsteady:
        return self

    def __exit__(self, *_: object) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.mark.parametrize("bad", [None, 502, 503, 504])
@pytest.mark.parametrize(
    ("method", "path"), [("GET", "/x?page=1"), ("POST", f"/r/statuses/{HEAD}")]
)
def test_a_passing_failure_is_asked_again(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    bad: int | None,
    method: str,
    path: str,
) -> None:
    with Unsteady(monkeypatch, bad, bad, 200) as hub:
        assert hub.call(method, path) == []
    assert hub.asked == [method] * 3
    assert hub.waits == [2, 5]
    said = capsys.readouterr().out
    assert said.count("asked again") == 2
    assert "t0ken" not in said


def test_a_failure_that_lasts_is_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    with Unsteady(monkeypatch, *[None] * 4) as hub, pytest.raises(ConnectionError):
        hub.call("GET", "/x")
    with Unsteady(monkeypatch, *[503] * 4) as hub, pytest.raises(cla.ApiError):
        hub.call("GET", "/x")
    assert hub.waits == [2, 5, 10]


@pytest.mark.parametrize("refusal", [401, 403, 404, 422, 500])
def test_a_refusal_is_not_asked_again(monkeypatch: pytest.MonkeyPatch, refusal: int) -> None:
    with Unsteady(monkeypatch, refusal) as hub, pytest.raises(cla.ApiError):
        hub.call("GET", "/x")
    assert hub.asked == ["GET"]


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/r/issues/7/comments"),
        ("PUT", "/r/contents/cla.json"),
        ("POST", "/r/statuses/x/comments"),
    ],
)
def test_what_cannot_be_done_twice_is_not_asked_again(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str
) -> None:
    with Unsteady(monkeypatch, None) as hub, pytest.raises(ConnectionError):
        hub.call(method, path)
    assert hub.asked == [method]
