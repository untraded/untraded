# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Steam sign-in, sign-out and the signed-in user.

Sign-in is by invitation during the beta: Steam proves who the user is, and the database opens
a session only for a Steam account that has a user (`open_auth_session`, migration 0002). The
session cookie holds a random token; the database stores its sha256.

A team's invitation link also lets a new Steam account in (migration 0016): `/auth/steam` keeps
its token in the sign-in cookie, and the callback hands its hash to `open_auth_session`.

An instance may open its sign-up (`UNTRADED_SIGNUP=open`, migration 0023): then any Steam
account gets in, up to `UNTRADED_MAX_USERS` accounts. Every new account gives its consent before
anything else (the web's `/welcome`), whichever way it came in.

A Steam account that is not let in (not invited, or the beta is full) may ask for an invitation
(migration 0011): the callback gives it a short-lived signed cookie naming the account Steam
just proved, and `POST /auth/invitation-request` records the request with it. Nothing is
recorded unless the visitor asks.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import hashlib
import hmac
import re
import secrets
import time
import urllib.parse
import uuid
from typing import Annotated

import httpx
from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import AfterValidator, BaseModel

from untraded_api import steam
from untraded_api.db import Database
from untraded_api.deps import (
    CLEAR_CACHE,
    COOKIE,
    MUST_AGREE,
    ConnDep,
    DatabaseDep,
    SettingsDep,
    UserDep,
    current_user,
    is_demo,
    token_hash,
)
from untraded_api.settings import Settings
from untraded_api.signup_steps import CounterDep

router = APIRouter()

REQUEST_COOKIE = "untraded_invitation_request"
REQUEST_SECONDS = 30 * 60
"""How long a visitor who is not invited has to ask for an invitation after signing in."""
_REQUEST_KEY = secrets.token_bytes(32)
"""Signs the request cookie; a new one at each start of the API ends the pending cookies."""


def request_token(steam_id: int, now: float | None = None) -> str:
    expires = int((now if now is not None else time.time()) + REQUEST_SECONDS)
    payload = f"{steam_id}.{expires}"
    return f"{payload}.{hmac.new(_REQUEST_KEY, payload.encode(), hashlib.sha256).hexdigest()}"


def requested_steam_id(token: str | None, now: float | None = None) -> int | None:
    """The Steam account a request cookie names, or None when it is missing, forged or old."""
    if not token or token.count(".") != 2:
        return None
    steam_id, expires, signature = token.split(".")
    expected = hmac.new(_REQUEST_KEY, f"{steam_id}.{expires}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected) or not (steam_id + expires).isdigit():
        return None
    if int(expires) < (now if now is not None else time.time()):
        return None
    return int(steam_id)


class Consent(BaseModel):
    text_version: str
    analysis: bool
    research_corpus: bool
    recorded_at: dt.datetime


STEAM_REFUSALS = frozenset({"403", "412"})


def last_error_code(stored: str | None) -> str | None:
    """What stopped the collector, as the site knows how to say it. The collector stores Steam's
    refusals with their reason, for the operator (`403: invalid auth code (steamidkey)`): only
    their code goes out. Anything else is given as it is stored (`unreadable`)."""
    code = (stored or "").partition(":")[0]
    return code if code in STEAM_REFUSALS else stored


LastError = Annotated[str | None, AfterValidator(last_error_code)]
"""`ingest_source.last_error` in an answer: `403`, the player changed their authentication code;
`412`, the known share code is more than a month old; `unreadable`, `UNTRADED_SECRET_KEY` does not
open their code. The player fixes each by giving their codes again."""


class Source(BaseModel):
    enabled: bool
    last_success_at: dt.datetime | None
    last_error: LastError


class WorkspaceRef(BaseModel):
    id: uuid.UUID
    kind: str
    """`personal` or `team`."""
    name: str
    slug: str
    role: str
    """The name of the user's role there."""
    permissions: list[str]
    """That role's permissions (`*` grants them all); none while `agreement_required`."""
    agreement_required: bool = False
    """The user has yet to agree to share their matches with this team, or its text changed: it
    answers 403 `team_consent_required` until they do (`POST /teams/{slug}/agreement`)."""


class Me(BaseModel):
    id: uuid.UUID
    steam_id: str
    """A string: Steam ids do not fit in a JavaScript number."""
    display_name: str
    admin: bool
    consent: Consent | None
    """The player's current consent; null before they give it."""
    consent_version: str
    """The current consent text: a player whose consent names another version agrees again."""
    source: Source | None
    """How the collector follows their Valve matches; null before they give their codes."""
    can_add_source: bool
    """Whether this server can keep the codes (it has UNTRADED_SECRET_KEY)."""
    demo: bool = False
    """The public demo account (`/auth/demo`): anonymized matches, read-only."""
    workspaces: list[WorkspaceRef] = []
    """The user's workspaces: their personal one first, then their teams by name."""
    teams_open: bool = False
    """Whether team mode is open here (`UNTRADED_TEAMS`): closed, nobody creates or joins a team,
    and the teams that exist stay readable."""


GO_COOKIE = "untraded_go"
"""Set by the web's `/faceit` for a visitor who is signed out (`apps/web/src/lib/go.ts`): once
signed in, they go on there."""
GO_FACEIT = "faceit"
"""Its one value. Compared, and never part of an address."""

SIGNIN_COOKIE = "untraded_signin"


def signin_cookie(settings: Settings) -> str:
    """Over https, `__Host-`: the browser takes it only from this exact host, so a subdomain or
    a forged plain-http answer cannot plant its own nonce (cookie tossing)."""
    return f"__Host-{SIGNIN_COOKIE}" if settings.cookie_secure else SIGNIN_COOKIE


INVITE_TOKEN = re.compile(r"^[A-Za-z0-9_-]{32,128}$")
"""A team invitation's token (`teams.create_invitation`): never a dot, the cookie's separator."""

SIGNIN_SECONDS = 10 * 60
"""How long a sign-in started here may take at Steam."""


def callback_url(settings: Settings, state: str) -> str:
    """Where Steam sends the user back: `state` is the nonce of the sign-in cookie, so only the
    browser that started the sign-in can finish it (no login CSRF: another site cannot send a
    visitor a callback URL that signs them into someone else's account)."""
    return f"{settings.public_url}/auth/steam/callback?state={state}"


def back_to_web(settings: Settings, outcome: str | None = None) -> RedirectResponse:
    query = f"?signin={outcome}" if outcome else ""
    return RedirectResponse(f"{settings.web_url}/{query}", status.HTTP_303_SEE_OTHER)


@router.get("/auth/steam")
def sign_in(
    settings: SettingsDep, count: CounterDep, team_invite: str | None = None
) -> RedirectResponse:
    """Sends the visitor to Steam. With `team_invite` (the token of a team's invitation link),
    the token rides in the sign-in cookie, after the nonce: back from Steam, a valid link lets a
    new account into the beta, and the visitor lands on the link's page to confirm (`/join/`).
    Nothing is joined here."""
    parts = urllib.parse.urlsplit(settings.public_url)
    realm = f"{parts.scheme}://{parts.netloc}/"
    state = secrets.token_urlsafe(24)
    url = steam.login_url(callback_url(settings, state), realm)
    response = RedirectResponse(url, status.HTTP_303_SEE_OTHER)
    # Team mode closed (`UNTRADED_TEAMS`): a team's link lets nobody in, and leads nowhere.
    invite = (
        team_invite if settings.teams and team_invite and INVITE_TOKEN.match(team_invite) else None
    )
    response.set_cookie(
        signin_cookie(settings),
        f"{state}.{invite}" if invite else state,
        max_age=SIGNIN_SECONDS,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",  # sent back on Steam's redirect, a top-level navigation
        path="/",
    )
    count("steam")
    return response


@router.get("/auth/steam/callback")
def sign_in_callback(
    request: Request, db: DatabaseDep, settings: SettingsDep, count: CounterDep
) -> RedirectResponse:
    response = _callback(request, db, settings, count)
    response.delete_cookie(
        signin_cookie(settings), path="/", secure=settings.cookie_secure, httponly=True
    )
    return response


def _callback(
    request: Request, db: Database, settings: Settings, count: CounterDep
) -> RedirectResponse:
    client: httpx.Client = request.app.state.steam_client
    state, _, invite = request.cookies.get(signin_cookie(settings), "").partition(".")
    if not state or not hmac.compare_digest(state, request.query_params.get("state", "")):
        return back_to_web(settings, "failed")  # not started in this browser, or too long ago
    try:
        steam_id = steam.verify(dict(request.query_params), callback_url(settings, state), client)
    except steam.SteamSignInError:
        return back_to_web(settings, "failed")
    if not settings.teams or not INVITE_TOKEN.match(invite):
        invite = ""  # a link started before team mode closed lets nobody in either
    persona = None
    if (invite or settings.signup_open) and settings.steam_api_key:
        # A new account's first name: its Steam name, as an admin's invitation names it.
        persona = steam.persona_name(client, settings.steam_api_key, steam_id)
    token = secrets.token_urlsafe(32)
    with db.transaction(None) as conn:
        row = conn.execute(
            "SELECT open_auth_session(%s, %s, %s, %s, %s, %s, %s)",
            (
                steam_id,
                token_hash(token),
                settings.session_ttl,
                token_hash(invite) if invite else None,
                persona,
                settings.signup_open,
                settings.max_users,
            ),
        ).fetchone()
    if row is None or row[0] is None:
        count("back")
        refused = back_to_web(settings, "full" if beta_full(db, settings) else "not_invited")
        refused.set_cookie(
            REQUEST_COOKIE,
            request_token(steam_id),
            max_age=REQUEST_SECONDS,
            httponly=True,
            secure=settings.cookie_secure,
            samesite="lax",
            path="/",
        )
        # From the public demo, a visitor not invited yet signs in to ask for an invitation: the
        # demo's session ends, or the web would show the demo again instead of the request form.
        user = current_user(request, db)
        if user is not None and is_demo(db, settings, user):
            with db.transaction(None) as conn:
                conn.execute(
                    "SELECT close_auth_session(%s)", (token_hash(request.cookies[COOKIE]),)
                )
            refused.delete_cookie(COOKIE, path="/", secure=settings.cookie_secure, httponly=True)
            refused.headers.update(CLEAR_CACHE)
        return refused
    count("back", token)
    if invite:
        response = RedirectResponse(f"{settings.web_url}/join/{invite}", status.HTTP_303_SEE_OTHER)
    elif request.cookies.get(GO_COOKIE) == GO_FACEIT:
        # The web's page drops the cookie.
        response = RedirectResponse(f"{settings.web_url}/faceit", status.HTTP_303_SEE_OTHER)
    else:
        response = back_to_web(settings)
    response.set_cookie(
        COOKIE,
        token,
        max_age=int(settings.session_ttl.total_seconds()),
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return response


@router.post("/auth/invitation-request")
def request_invitation(
    request: Request, db: DatabaseDep, settings: SettingsDep
) -> RedirectResponse:
    """A visitor who is not invited asks for an invitation (a form on the web's home page): the
    request names the Steam account the sign-in just proved. Back to the web with
    `?signin=requested`, or `?signin=request_expired` without a valid cookie."""
    steam_id = requested_steam_id(request.cookies.get(REQUEST_COOKIE))
    if steam_id is None:
        return back_to_web(settings, "request_expired")
    name = None
    if settings.steam_api_key:
        name = steam.persona_name(request.app.state.steam_client, settings.steam_api_key, steam_id)
    with db.transaction(None) as conn:
        conn.execute("SELECT request_invitation(%s, %s)", (steam_id, name))
    response = back_to_web(settings, "requested")
    response.delete_cookie(REQUEST_COOKIE, path="/", secure=settings.cookie_secure, httponly=True)
    return response


class Signup(BaseModel):
    mode: str
    """`open`: signing in with Steam creates an account; `invite`: an invitation is needed."""
    full: bool
    """In `open` mode, whether the beta has reached its cap: a new account asks for a place."""
    counted: bool = False
    """Whether the landing page says it was shown (`POST /signup/landing`): `signup_counts`."""


def beta_full(db: Database, settings: Settings) -> bool:
    """Whether open sign-up has reached `UNTRADED_MAX_USERS` (always false in `invite` mode)."""
    if not settings.signup_open or settings.max_users is None:
        return False
    with db.transaction(None) as conn:
        row = conn.execute("SELECT signup_accounts()").fetchone()
    return row is not None and row[0] >= settings.max_users


@router.get("/signup")
def signup(db: DatabaseDep, settings: SettingsDep) -> Signup:
    """How a new account gets in here, for the web's texts. Public: it says whether the beta is
    full, never how many accounts there are."""
    return Signup(
        mode="open" if settings.signup_open else "invite",
        full=beta_full(db, settings),
        counted=settings.signup_counts,
    )


DEMO_SESSION = dt.timedelta(hours=2)
"""Short: the worker purges expired sessions, so the public demo cannot pile rows up."""


@router.get("/auth/demo")
def demo_sign_in(
    request: Request, db: DatabaseDep, settings: SettingsDep, count: CounterDep
) -> RedirectResponse:
    """Opens a read-only session on the demo account (`UNTRADED_DEMO_STEAM_ID`), for anyone: no
    Steam sign-in. 404 when this server has no demo. A visitor already signed in (a player, or
    the demo) keeps their session: a link elsewhere cannot sign a player out."""
    if settings.demo_steam_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no demo here")
    if current_user(request, db) is not None:
        return back_to_web(settings)
    token = secrets.token_urlsafe(32)
    with db.transaction(None) as conn:
        row = conn.execute(
            "SELECT open_auth_session(%s, %s, %s)",
            (settings.demo_steam_id, token_hash(token), DEMO_SESSION),
        ).fetchone()
    if row is None or row[0] is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no demo here")
    count("demo")
    response = back_to_web(settings)
    response.set_cookie(
        COOKIE,
        token,
        max_age=int(DEMO_SESSION.total_seconds()),
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )
    return response


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def sign_out(request: Request, response: Response, db: DatabaseDep, settings: SettingsDep) -> None:
    token = request.cookies.get(COOKIE)
    if token:
        with db.transaction(None) as conn:
            conn.execute("SELECT close_auth_session(%s)", (token_hash(token),))
    response.delete_cookie(COOKIE, path="/", secure=settings.cookie_secure, httponly=True)
    # The demo account signs out here too (`DEMO_MAY_POST`): every session clears the cache.
    response.headers.update(CLEAR_CACHE)


@router.get("/me")
def me(conn: ConnDep, user: UserDep, settings: SettingsDep) -> Me:
    row = conn.execute(
        "SELECT id, steam_id, display_name FROM app_user WHERE id = %s", (user,)
    ).fetchone()
    if row is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in")
    consent = conn.execute(
        "SELECT text_version, analysis, research_corpus, recorded_at FROM consent_current "
        "WHERE user_id = %s",
        (user,),
    ).fetchone()
    source = conn.execute("SELECT enabled, last_success_at, last_error FROM my_source()").fetchone()
    workspaces = conn.execute(
        f"""
        SELECT w.id, w.kind::text, w.name, w.slug::text, w.role, w.permissions, {MUST_AGREE}
        FROM my_workspaces() w
        ORDER BY w.kind = 'team', lower(w.name), w.id
        """
    ).fetchall()
    return Me(
        id=row[0],
        steam_id=str(row[1]),
        display_name=row[2],
        admin=row[1] in settings.admins and row[1] != settings.demo_steam_id,
        demo=row[1] == settings.demo_steam_id,
        consent=Consent(
            text_version=consent[0],
            analysis=consent[1],
            research_corpus=consent[2],
            recorded_at=consent[3],
        )
        if consent
        else None,
        consent_version=settings.consent_version,
        source=Source(enabled=source[0], last_success_at=source[1], last_error=source[2])
        if source
        else None,
        can_add_source=settings.secret_key is not None,
        teams_open=settings.teams,
        workspaces=[
            WorkspaceRef(
                id=w[0],
                kind=w[1],
                name=w[2],
                slug=w[3],
                role=w[4],
                permissions=[] if w[6] else list(w[5]),
                agreement_required=w[6],
            )
            for w in workspaces
        ],
    )
