# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The CLA check of pull requests (`.github/workflows/cla.yml`): `cla.py check` after the CI of a
pull request, `cla.py sign` on a comment. It sets the `cla` status of the pull request's last
commit, and posts one comment that says how to sign.

It holds a token that writes, so it never runs, fetches nor reads a file of the pull request: it is
the default branch's own copy, asks GitHub's API who wrote the commits, and prints nothing a
contributor chose. In doubt (a commit without a GitHub account, a commit that just changed, an API
that fails), the status is not green.

Signatures live on the `cla-signatures` branch, in the format of the action this replaces, with the
version of CLA.md that was signed. Python's standard library only: nothing to install."""

from __future__ import annotations

import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

PHRASE = "I have read the CLA Document and I hereby sign the CLA"
RECHECK = "recheck"
CONTEXT = "cla"
BRANCH = "cla-signatures"
SIGNATURES = "signatures/v1/cla.json"
MARKER = "<!-- untraded-cla -->"
"""Starts our comment, to find it again: a pull request gets one, edited afterwards."""
OURS = "github-actions[bot]"
EXEMPT = {190758166: "GirardotN", 49699333: "dependabot[bot]"}
"""The accounts that sign nothing, by id (a login can change hands): the maintainers and the
bots."""
MAX_COMMITS = 250
"""GitHub lists no more commits of a pull request."""
TRIES = 5

CO_AUTHOR = re.compile(r"^co-authored-by:.*?<([^<>]*)>\s*$", re.IGNORECASE | re.MULTILINE)
NOREPLY = re.compile(r"(\d+)\+([A-Za-z0-9-]+(?:\[bot\])?)@users\.noreply\.github\.com")

Call = Callable[..., Any]
"""`call(method, path, body=None)`: a request to GitHub's API, its JSON answer."""


class ApiError(Exception):
    def __init__(self, status: int, method: str, path: str) -> None:
        super().__init__(f"GitHub answered {status} to {method} {path}")
        self.status = status


class IncompleteError(Exception):
    """The commits of the pull request could not all be read."""


def github(token: str, api: str) -> Call:
    def call(method: str, path: str, body: Any = None) -> Any:
        request = urllib.request.Request(
            f"{api}{path}",
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {token}",
                "User-Agent": "untraded-cla",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as answer:
                return json.loads(answer.read() or "null")
        except urllib.error.HTTPError as error:
            raise ApiError(error.code, method, path.split("?")[0]) from None

    return call


def pages(call: Call, path: str) -> Iterator[Any]:
    for page in range(1, 100):
        rows = call("GET", f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}")
        yield from rows
        if len(rows) < 100:
            return


class Cla:
    def __init__(self, call: Call, repository: str) -> None:
        self.call = call
        self.repo = f"/repos/{repository}"
        self.repository = repository

    # Who must sign

    def contributors(self, pull: dict[str, Any]) -> tuple[dict[int, str], list[str]]:
        """The accounts that must have signed (login by id), and the commits (short) that name
        someone without a GitHub account. Whoever opened the pull request is one of them: a
        commit's author is only what its email says."""
        people = {pull["user"]["id"]: pull["user"]["login"]}
        unknown: list[str] = []
        seen: list[str] = []
        for commit in pages(self.call, f"{self.repo}/pulls/{pull['number']}/commits"):
            sha = str(commit["sha"])
            seen.append(sha)
            author = commit["author"]
            if author and author.get("id"):
                people[author["id"]] = author["login"]
            else:
                unknown.append(sha[:8])
            for email in CO_AUTHOR.findall(commit["commit"]["message"]):
                if found := NOREPLY.fullmatch(email.strip()):
                    people[int(found[1])] = found[2]
                else:
                    unknown.append(sha[:8])
        if pull["commits"] > MAX_COMMITS or pull["head"]["sha"] not in seen:
            raise IncompleteError(f"over {MAX_COMMITS} commits, or pushed to in between")
        return {i: n for i, n in people.items() if i not in EXEMPT}, list(dict.fromkeys(unknown))

    # The signatures

    def signatures(self) -> tuple[dict[str, Any], str | None]:
        """The file, and the version to replace; empty before the first one."""
        try:
            found = self.call("GET", f"{self.repo}/contents/{SIGNATURES}?ref={BRANCH}")
        except ApiError as error:
            if error.status != 404:
                raise
            return {"signedContributors": []}, None
        content = json.loads(base64.b64decode(found["content"]))
        if not isinstance(content.get("signedContributors"), list):
            raise ValueError(f"{SIGNATURES} is not a list of signatures")
        return content, found["sha"]

    def signed(self) -> set[int]:
        return {int(s["id"]) for s in self.signatures()[0]["signedContributors"]}

    def version(self) -> str:
        """The version of CLA.md signed: its last commit on the default branch."""
        commits = self.call("GET", f"{self.repo}/commits?path=CLA.md&per_page=1")
        return str(commits[0]["sha"])

    def sign(self, comment: dict[str, Any], pull: dict[str, Any], repository_id: int) -> None:
        user = comment["user"]
        signature = {
            "name": user["login"],
            "id": user["id"],
            "comment_id": comment["id"],
            "created_at": comment["created_at"],
            "repoId": repository_id,
            "pullRequestNo": pull["number"],
            "cla": self.version(),
        }
        for attempt in range(1, TRIES + 1):
            content, sha = self.signatures()
            if any(int(s["id"]) == user["id"] for s in content["signedContributors"]):
                return
            content["signedContributors"].append(signature)
            text = json.dumps(content, indent=2, ensure_ascii=False) + "\n"
            body = {
                "message": f"CLA signed by account {user['id']} in #{pull['number']}",
                "content": base64.b64encode(text.encode()).decode(),
                "branch": BRANCH,
            } | ({"sha": sha} if sha else {})
            try:
                self.call("PUT", f"{self.repo}/contents/{SIGNATURES}", body)
            except ApiError as error:
                # Someone signed at the same moment: read the file again, then add to it.
                if error.status not in (409, 422) or attempt == TRIES:
                    raise
            else:
                return

    # What the pull request shows

    def status(self, sha: str, state: str, description: str) -> None:
        self.call(
            "POST",
            f"{self.repo}/statuses/{sha}",
            {
                "context": CONTEXT,
                "state": state,
                "description": description,
                "target_url": f"https://github.com/{self.repository}/blob/HEAD/CLA.md",
            },
        )

    def comment(self, number: int, text: str, *, only_edit: bool) -> None:
        """Writes our comment, or edits it; `only_edit`: leaves a pull request without one."""
        text = f"{MARKER}\n{text}"
        for old in pages(self.call, f"{self.repo}/issues/{number}/comments"):
            if old["user"]["login"] == OURS and old["body"].startswith(MARKER):
                if old["body"] != text:
                    self.call("PATCH", f"{self.repo}/issues/comments/{old['id']}", {"body": text})
                return
        if not only_edit:
            self.call("POST", f"{self.repo}/issues/{number}/comments", {"body": text})

    def check(self, pull: dict[str, Any]) -> bool:
        """Sets the status; returns whether everyone signed."""
        sha, number = pull["head"]["sha"], pull["number"]
        try:
            people, unknown = self.contributors(pull)
            signed = self.signed() if people else set()
            missing = sorted(name for i, name in people.items() if i not in signed)
            if not missing and not unknown:
                self.comment(number, "Everyone here has signed the CLA. Thank you!", only_edit=True)
                self.status(sha, "success", "Everyone has signed the CLA")
                return True
            self.status(sha, "failure", "The CLA is not signed yet: see the comment")
            self.comment(number, self.request(missing, unknown), only_edit=False)
            return False
        except Exception:
            self.status(sha, "error", "The check failed: comment `recheck` to try again")
            raise

    def request(self, missing: list[str], unknown: list[str]) -> str:
        parts = ["Thank you for this pull request!"]
        if missing:
            parts.append(
                f"Before we can merge it, {', '.join(f'`{name}`' for name in missing)} must sign "
                f"our [Contributor License Agreement](https://github.com/{self.repository}/blob/"
                "HEAD/CLA.md), once for all your pull requests. Read it, then post this comment, "
                f"alone:\n\n```\n{PHRASE}\n```"
            )
        if unknown:
            parts.append(
                f"We cannot tell which GitHub account is behind {', '.join(unknown)}: add the "
                "commit's email to your account (Settings, Emails), or write the commit again with "
                "an email of your account. A co-author needs their `users.noreply.github.com` "
                "address, the one with a number."
            )
        parts.append(f"To check again, comment `{RECHECK}`.")
        return "\n\n".join(parts)


def after_ci(cla: Cla, event: dict[str, Any]) -> None:
    """The open pull requests whose last commit the CI just ran on. Asked from the list: GitHub
    does not name the pull request when it comes from a fork."""
    sha = event["workflow_run"]["head_sha"]
    found = [p for p in pages(cla.call, f"{cla.repo}/pulls?state=open") if p["head"]["sha"] == sha]
    for listed in found:
        pull = cla.call("GET", f"{cla.repo}/pulls/{listed['number']}")  # with its commit count
        print(f"#{pull['number']}: {'signed' if cla.check(pull) else 'not signed'}")
    if not found:
        print("no open pull request at this commit: closed, or pushed to since")


def after_comment(cla: Cla, event: dict[str, Any]) -> None:
    """Records the signature of whoever wrote exactly `PHRASE`, for themselves, then checks."""
    said = event["comment"]["body"].strip()
    if "pull_request" not in event["issue"] or said not in (PHRASE, RECHECK):
        print("nothing to do")
        return
    pull = cla.call("GET", f"{cla.repo}/pulls/{int(event['issue']['number'])}")
    if pull["state"] != "open":
        print("not open")
        return
    if said == PHRASE:
        people, _ = cla.contributors(pull)
        if event["comment"]["user"]["id"] in people:
            cla.sign(event["comment"], pull, event["repository"]["id"])
        else:
            print("not asked to sign here: nothing recorded")
    print(f"#{pull['number']}: {'signed' if cla.check(pull) else 'not signed'}")


def main(argv: list[str]) -> int:
    actions = {"check": after_ci, "sign": after_comment}
    if len(argv) != 1 or argv[0] not in actions:
        print("usage: cla.py check|sign", file=sys.stderr)
        return 2
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    api = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    cla = Cla(github(os.environ["GITHUB_TOKEN"], api), os.environ["GITHUB_REPOSITORY"])
    actions[argv[0]](cla, event)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
