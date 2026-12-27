# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The API's configuration, from the environment."""

from __future__ import annotations

import datetime as dt
import math
import os
import re
from dataclasses import dataclass

from untraded_api.secrets_box import secret_key
from untraded_store import clips, discord_user, webpush


@dataclass(frozen=True)
class Settings:
    database_url: str
    """psycopg connection string (the SQLAlchemy `postgresql+psycopg://` form is accepted)."""
    public_url: str
    """Where the API is reached from browsers, e.g. `https://app.untraded.gg/api`: Steam sends
    the user back to `{public_url}/auth/steam/callback`."""
    web_url: str
    """Where the user lands after signing in or out."""
    session_ttl: dt.timedelta = dt.timedelta(days=30)
    cookie_secure: bool = True
    """Off only for local development over plain http."""
    admins: frozenset[int] = frozenset()
    """SteamID64s of the admins (`UNTRADED_ADMIN_STEAM_IDS`, comma-separated): they manage
    invitations and sources (`/admin`)."""
    consent_version: str = "3"
    """The version of the consent text the site shows (`UNTRADED_CONSENT_VERSION`): a player
    agrees to this one."""
    team_consent_version: str = "1"
    """The version of the text the site shows before sharing one's matches with a team
    (`UNTRADED_TEAM_CONSENT_VERSION`). A member who agreed to another is asked again: the team's
    pages wait for their answer, while their earlier agreement stands. They still open a match of
    the team by its address (`/matches/{id}`), and their matches still count for it."""
    secret_key: bytes | None = None
    """`UNTRADED_SECRET_KEY`, decoded: encrypts the codes players give. Without it, players
    cannot add their matches on the site."""
    steam_api_key: str | None = None
    """`STEAM_WEB_API_KEY`: checks a player's codes with Steam before keeping them."""
    faceit_api_key: str | None = None
    """`FACEIT_API_KEY` (FACEIT Data API, server side): the date of a FACEIT demo sent, from its
    match. Without it, the date the player gives stays."""
    backups_dir: str | None = None
    """`UNTRADED_BACKUPS_DIR`: where the `backup` service writes its dumps, for `/admin/health`."""
    store_dir: str | None = None
    """`UNTRADED_STORE_DIR`: the worker's store (read-only here), for the round replays."""
    uploads_dir: str | None = None
    """`UNTRADED_UPLOADS_DIR`: where the demos players send are written, for the worker to take
    (`ingest_upload`). Without it, players cannot send demos."""
    upload_max_bytes: int = 400_000_000
    """`UNTRADED_UPLOAD_MAX_MB`: the largest file a player may send (FACEIT demos: up to 300 MB)."""
    uploads_per_day: int = 20
    """`UNTRADED_UPLOADS_PER_DAY`: uploads per player in 24 hours; 0 for no limit."""
    uploads_in_flight: int = 3
    """`UNTRADED_UPLOADS_IN_FLIGHT`: a player's uploads not yet analysed; 0 for no limit."""
    upload_min_free_bytes: int = 5_000_000_000
    """`UNTRADED_UPLOAD_MIN_FREE_GB`: uploads are refused when the disk has less free space."""
    worker_min_free_bytes: int = 5_000_000_000
    """`UNTRADED_WORKER_MIN_FREE_GB`, the worker's own: downloads wait while the store has less free
    space (0: never), and parses below 2.5 GB. Shown on the admin's health page."""
    clip_store: clips.ClipStore | None = None
    """Where a team's clips are (`UNTRADED_CLIPS_STORE`, `untraded_store.clips.from_env`): the
    store's directory by default. None: clips are off here."""
    clip_max_bytes: int = 30_000_000
    """`UNTRADED_CLIP_MAX_MB`: the largest clip a member may send."""
    clip_max_seconds: int = 30
    """`UNTRADED_CLIP_MAX_SECONDS`: the longest clip, which the worker checks (shown here)."""
    clips_per_team: int = 200
    """`UNTRADED_CLIPS_PER_TEAM`: clips a team keeps at most; 0 for no limit."""
    clips_team_bytes: int = 5_000_000_000
    """`UNTRADED_CLIPS_TEAM_GB`: the size of a team's clips at most; 0 for no limit."""
    clips_per_day: int = 20
    """`UNTRADED_CLIPS_PER_DAY`: clips a team sends in 24 hours; 0 for no limit."""
    clips_in_flight: int = 3
    """Clips of a team still being checked by the worker, at most."""
    demo_steam_id: int | None = None
    """`UNTRADED_DEMO_STEAM_ID`: the demo account (`untraded-worker import-demo`), open to anyone
    in read-only through `/auth/demo`; unset, there is no public demo."""
    signup_open: bool = False
    """`UNTRADED_SIGNUP=open`: any Steam account that signs in gets an account (it still gives
    its consent first). `invite`, the default: only an admin's invitation or a team's invitation
    link lets a new account in, so a private instance is not open to the internet by surprise."""
    teams: bool = False
    """`UNTRADED_TEAMS=on`: team mode is open here. `off`, the default: an admin creates no team,
    nobody joins one (by an invitation link, or by signing in through one) and no link is made;
    the teams that exist (the demo's included) stay readable. Whatever it is, each member agrees
    to share their matches with their team first (`team_consent_version`): the consent to the
    analysis does not cover it."""
    max_users: int | None = None
    """`UNTRADED_MAX_USERS`, in open sign-up: past this many accounts (`signup_accounts()`), a
    new account asks for an invitation instead. Unset or 0: no cap. Invitations ignore it."""

    signup_counts: bool = False
    """`UNTRADED_SIGNUP_COUNTS`, `on` unless set to `off`: the visits that reach each step before an
    account are counted, as totals per day (`signup_steps`), for the admin's page (`funnel`)."""

    faceit_links: bool = False
    """`UNTRADED_FACEIT_LINKS=on`: players may send the link of a FACEIT demo with the browser
    extension, and the API downloads it. `off`, the default, refuses new tokens and links at
    once, an existing token's included."""
    faceit_demo_hosts: frozenset[str] = frozenset()
    """`UNTRADED_FACEIT_DEMO_HOSTS`, comma-separated: hosts of FACEIT demos to accept besides those
    `faceit_fetch` knows, each by its whole name."""
    extension_firefox_url: str | None = None
    """`UNTRADED_EXTENSION_FIREFOX_URL`: where the extension is installed from, shown on the
    site."""
    extension_chrome_url: str | None = None
    """`UNTRADED_EXTENSION_CHROME_URL`, the same."""

    vapid_public_key: str | None = None
    """`UNTRADED_VAPID_PUBLIC_KEY`: the key browsers subscribe to the app notifications with (the
    worker holds the private one). None: the channel is off, and the site does not offer it."""
    discord_oauth: discord_user.OAuthApp | None = None
    """`UNTRADED_DISCORD_CLIENT_ID` and `UNTRADED_DISCORD_CLIENT_SECRET`: the Discord application
    a player links their account with, for the bot's direct messages. None: the channel is off."""
    discord_url: str | None = None
    """`UNTRADED_DISCORD_URL`: the instance's Discord server, which a player joins so that the
    bot may write to them."""

    @classmethod
    def from_env(cls) -> Settings:
        url = os.environ.get(
            "UNTRADED_DATABASE_URL", "postgresql://untraded:untraded@localhost:5432/untraded"
        )
        public = os.environ.get("UNTRADED_PUBLIC_URL", "http://localhost:8000").rstrip("/")
        return cls(
            database_url=url.replace("postgresql+psycopg://", "postgresql://", 1),
            public_url=public,
            web_url=os.environ.get("UNTRADED_WEB_URL", "http://localhost:3000").rstrip("/"),
            session_ttl=dt.timedelta(days=float(os.environ.get("UNTRADED_SESSION_DAYS", "30"))),
            cookie_secure=public.startswith("https://"),
            admins=frozenset(
                int(part)
                for part in os.environ.get("UNTRADED_ADMIN_STEAM_IDS", "").split(",")
                if part.strip()
            ),
            consent_version=os.environ.get("UNTRADED_CONSENT_VERSION", "3"),
            team_consent_version=team_text(os.environ.get("UNTRADED_TEAM_CONSENT_VERSION")),
            secret_key=secret_key(key) if (key := os.environ.get("UNTRADED_SECRET_KEY")) else None,
            steam_api_key=os.environ.get("STEAM_WEB_API_KEY") or None,
            faceit_api_key=os.environ.get("FACEIT_API_KEY") or None,
            backups_dir=os.environ.get("UNTRADED_BACKUPS_DIR") or None,
            store_dir=os.environ.get("UNTRADED_STORE_DIR") or None,
            uploads_dir=os.environ.get("UNTRADED_UPLOADS_DIR") or None,
            upload_max_bytes=int(float(os.environ.get("UNTRADED_UPLOAD_MAX_MB", "400")) * 1e6),
            uploads_per_day=int(os.environ.get("UNTRADED_UPLOADS_PER_DAY", "20")),
            uploads_in_flight=int(os.environ.get("UNTRADED_UPLOADS_IN_FLIGHT", "3")),
            demo_steam_id=demo_account(os.environ.get("UNTRADED_DEMO_STEAM_ID")),
            signup_open=signup_mode(os.environ.get("UNTRADED_SIGNUP")) == "open",
            max_users=max_users(os.environ.get("UNTRADED_MAX_USERS")),
            teams=teams_mode(os.environ.get("UNTRADED_TEAMS")) == "on",
            signup_counts=on_off("UNTRADED_SIGNUP_COUNTS", default="on"),
            faceit_links=on_off("UNTRADED_FACEIT_LINKS"),
            faceit_demo_hosts=host_names("UNTRADED_FACEIT_DEMO_HOSTS"),
            extension_firefox_url=https_url("UNTRADED_EXTENSION_FIREFOX_URL"),
            extension_chrome_url=https_url("UNTRADED_EXTENSION_CHROME_URL"),
            vapid_public_key=vapid_public_key(os.environ.get("UNTRADED_VAPID_PUBLIC_KEY")),
            discord_oauth=discord_oauth(
                os.environ.get("UNTRADED_DISCORD_CLIENT_ID"),
                os.environ.get("UNTRADED_DISCORD_CLIENT_SECRET"),
            ),
            discord_url=optional_https_url("UNTRADED_DISCORD_URL"),
            clip_store=clips.from_env(),
            clip_max_bytes=int(float(os.environ.get("UNTRADED_CLIP_MAX_MB", "30")) * 1e6),
            clip_max_seconds=round(float(os.environ.get("UNTRADED_CLIP_MAX_SECONDS", "30"))),
            clips_per_team=int(os.environ.get("UNTRADED_CLIPS_PER_TEAM", "200")),
            clips_team_bytes=int(float(os.environ.get("UNTRADED_CLIPS_TEAM_GB", "5")) * 1e9),
            clips_per_day=int(os.environ.get("UNTRADED_CLIPS_PER_DAY", "20")),
            upload_min_free_bytes=int(
                float(os.environ.get("UNTRADED_UPLOAD_MIN_FREE_GB", "5")) * 1e9
            ),
            worker_min_free_bytes=worker_min_free(os.environ.get("UNTRADED_WORKER_MIN_FREE_GB")),
        )


def worker_min_free(value: str | None) -> int:
    """`UNTRADED_WORKER_MIN_FREE_GB` in bytes (5 GB unset), checked as the worker checks it."""
    gigabytes = float(value) if value and value.strip() else 5.0
    if not (math.isfinite(gigabytes) and gigabytes >= 0):
        raise ValueError(f"UNTRADED_WORKER_MIN_FREE_GB must be >= 0, got {value}")
    return int(gigabytes * 1e9)


FIRST_REAL_STEAM_ID = 76561197960265728
"""The first SteamID64 of an individual account: a demo account's id is below it."""


def demo_account(value: str | None) -> int | None:
    """`UNTRADED_DEMO_STEAM_ID`, refused unless it is a fake id: set to a real player's by
    mistake, it would open their account to anyone."""
    if not value or not value.strip():
        return None
    steam_id = int(value)
    if steam_id >= FIRST_REAL_STEAM_ID:
        raise ValueError("UNTRADED_DEMO_STEAM_ID must be a fake id (untraded-worker import-demo)")
    return steam_id


SIGNUP_MODES = ("invite", "open")
MAX_USERS_LIMIT = 1_000_000
"""Far above any instance, and within the database's `integer`."""


def signup_mode(value: str | None) -> str:
    """`UNTRADED_SIGNUP`: `invite` when unset; anything else than the two modes is refused, so a
    typo cannot open an instance, or close it, without anyone noticing."""
    mode = (value or "").strip().lower() or "invite"
    if mode not in SIGNUP_MODES:
        raise ValueError("UNTRADED_SIGNUP must be `invite` or `open`")
    return mode


def max_users(value: str | None) -> int | None:
    """`UNTRADED_MAX_USERS`: None (no cap) when unset or 0; a negative number is refused."""
    if not value or not value.strip():
        return None
    cap = int(value)
    if not 0 <= cap <= MAX_USERS_LIMIT:
        raise ValueError(f"UNTRADED_MAX_USERS must be from 0 (no cap) to {MAX_USERS_LIMIT}")
    return cap or None


TEAMS_MODES = ("off", "on")


def teams_mode(value: str | None) -> str:
    """`UNTRADED_TEAMS`: `off` when unset; anything else than the two modes is refused, so a typo
    cannot open team mode without anyone noticing."""
    mode = (value or "").strip().lower() or "off"
    if mode not in TEAMS_MODES:
        raise ValueError("UNTRADED_TEAMS must be `off` or `on`")
    return mode


def team_text(value: str | None) -> str:
    """`UNTRADED_TEAM_CONSENT_VERSION`: `1` when unset or empty (an empty version is none)."""
    return (value or "").strip() or "1"


def on_off(variable: str, default: str = "off") -> bool:
    """A switch, `default` when unset; anything else than `on` or `off` is refused at start."""
    value = os.environ.get(variable, "").strip().lower() or default
    if value not in ("off", "on"):
        raise ValueError(f"{variable} must be `off` or `on`")
    return value == "on"


HOST_NAME = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]")
BUCKET = re.compile(r"[a-z0-9-]+\.s3\.[a-z0-9-]+\.backblazeb2\.com")
"""Backblaze's other hosts serve everyone's buckets."""


def host_names(variable: str) -> frozenset[str]:
    """Whole host names, comma-separated; an address, a wildcard, a part of a name or a host that
    serves everyone's files is refused at start."""
    names = {part.strip().lower() for part in os.environ.get(variable, "").split(",")} - {""}
    for name in names:
        if len(name) > 253 or HOST_NAME.fullmatch(name) is None:
            raise ValueError(f"{variable} takes whole host names, comma-separated")
        if name.endswith("backblazeb2.com") and BUCKET.fullmatch(name) is None:
            raise ValueError(f"{variable}: {name} serves everyone's files")
    return frozenset(names)


def https_url(variable: str) -> str | None:
    """A page the site links to, or None when unset; anything but https is refused at start (a
    `javascript:` address, for one)."""
    value = os.environ.get(variable, "").strip()
    if value and not value.startswith("https://"):
        raise ValueError(f"{variable} must be an https address")
    return value or None


def vapid_public_key(value: str | None) -> str | None:
    """`UNTRADED_VAPID_PUBLIC_KEY`, or None when unset; a value that is not a P-256 public key in
    base64url is refused at start (browsers would refuse it, silently)."""
    key = (value or "").strip()
    if not key:
        return None
    if not webpush.public_key_valid(key):
        raise ValueError("UNTRADED_VAPID_PUBLIC_KEY is not a P-256 public key in base64url")
    return key


def discord_oauth(client_id: str | None, secret: str | None) -> discord_user.OAuthApp | None:
    """The Discord application, or None when either variable is unset; one set without the
    other is refused at start."""
    client_id, secret = (client_id or "").strip(), (secret or "").strip()
    if not client_id and not secret:
        return None
    if not (client_id and secret):
        raise ValueError(
            "UNTRADED_DISCORD_CLIENT_ID and UNTRADED_DISCORD_CLIENT_SECRET go together"
        )
    return discord_user.OAuthApp(client_id, secret)


def optional_https_url(variable: str) -> str | None:
    """A page the site links to, or None when unset or not https: a variable the site already
    reads on its own, which must not stop the API on a value the site tolerates."""
    value = os.environ.get(variable, "").strip()
    return value if value.startswith("https://") and not any(c.isspace() for c in value) else None
