# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The HTTP API: Steam sign-in (`auth`), the matches the user may see (`matches`), their play
sessions with their report (`sessions`), the report sent to them (`notifications`), what an
invited player gives on the site (`onboarding`), the demos they send (`uploads`, `extension`),
their teams (`teams`), the count of the steps before an account (`signup_steps`), and the admin's
routes (`admin`, `funnel`).

Every route that reads data runs in one transaction as `untraded_api`, seen as the signed-in
user (`deps.as_user`): row-level security (ADR 0011) decides what it returns. The admin's
routes are the exception (`deps.admin`).
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import Depends, FastAPI

from untraded_api import (
    admin,
    auth,
    clips,
    extension,
    feedback,
    funnel,
    habits,
    matches,
    notifications,
    onboarding,
    sessions,
    signup_steps,
    team_discord,
    team_findings,
    team_matches,
    team_overlay,
    team_review,
    team_rounds,
    team_stats,
    team_stratbook,
    teams,
    uploads,
)
from untraded_api.db import Database
from untraded_api.deps import BODY_MAX, COOKIE, refuse_demo_writes
from untraded_api.faceit_fetch import Downloads
from untraded_api.settings import Settings
from untraded_store import discord, discord_user
from untraded_store.consent import tells_of_faceit

__all__ = ["COOKIE", "create_app"]


def create_app(settings: Settings, *, steam_client: httpx.Client | None = None) -> FastAPI:
    db = Database(
        settings.database_url,
        team_text=settings.team_consent_version,
        demo_steam_id=settings.demo_steam_id,
    )
    client = steam_client or httpx.Client()
    downloads = Downloads()
    if (settings.faceit_links or settings.faceit_api_key) and not tells_of_faceit(
        settings.consent_version
    ):
        logging.getLogger("untraded.api").warning(
            "UNTRADED_CONSENT_VERSION=%s: this text does not say that FACEIT is asked about the "
            "players' matches, so importing from it is off, and the matches of those who agree to "
            "it are not checked with FACEIT (docs/self-hosting.md)",
            settings.consent_version,
        )

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        db.open()
        try:
            yield
        finally:
            downloads.close()  # before the database: each records that it was cut
            db.close()
            client.close()

    app = FastAPI(
        title="Untraded API",
        version="0.0.0",
        lifespan=lifespan,
        # Their pages load a script from another site, on the address players sign in at.
        docs_url=None,
        redoc_url=None,
        max_body_size=BODY_MAX,
        dependencies=[Depends(refuse_demo_writes)],
    )
    app.state.db = db
    app.state.settings = settings
    app.state.steam_client = client
    app.state.faceit_downloads = downloads
    app.state.round_summaries = team_overlay.Summaries()
    app.state.signup_rate = signup_steps.Rate()
    app.state.discord = discord.https  # how a team's Discord webhook is called; tests replace it
    app.state.discord_user = discord_user.https  # a player's Discord link; tests replace it

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(auth.router)
    app.include_router(matches.router)
    app.include_router(sessions.router)
    app.include_router(habits.router)
    app.include_router(notifications.router)
    app.include_router(feedback.router)
    app.include_router(onboarding.router)
    app.include_router(admin.router)
    app.include_router(funnel.router)
    app.include_router(signup_steps.router)
    app.include_router(uploads.router)
    app.include_router(uploads.team_router)
    app.include_router(extension.router)
    app.include_router(teams.router)
    app.include_router(teams.admin_router)
    app.include_router(team_matches.router)
    app.include_router(team_review.router)
    app.include_router(team_findings.router)
    app.include_router(team_rounds.router)
    app.include_router(team_overlay.router)
    app.include_router(team_stats.router)
    app.include_router(team_stratbook.router)
    app.include_router(team_discord.router)
    app.include_router(clips.router)
    return app
