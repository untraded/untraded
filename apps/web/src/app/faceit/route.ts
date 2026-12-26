// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { NextResponse } from "next/server";
import { getMe } from "@/lib/api";
import { faceitAnswer, GO_COOKIE } from "@/lib/go";

// It depends on who asks, and sets a cookie.
export const dynamic = "force-dynamic";

/** The FACEIT steps, wherever the link is opened and whether signed in or not (`lib/go.ts`). The
 * redirects are relative: the site's address behind a proxy is not known here. */
export async function GET(): Promise<Response> {
  const { location, cookie } = faceitAnswer(await getMe().catch(() => undefined));
  const response = new NextResponse(null, {
    status: 307,
    headers: { Location: location, "Cache-Control": "no-store" },
  });
  response.cookies.set(GO_COOKIE, cookie ?? "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: cookie ? 60 * 60 : 0,
    // Like the session's, which the API sets: only where the site is on https.
    secure: process.env.UNTRADED_SITE_URL?.startsWith("https:") ?? false,
  });
  return response;
}
