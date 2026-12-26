// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// `/faceit`: the short address of the FACEIT steps, passed from a phone to a computer or from a
// browser to another, where the player is usually signed out. The destination waits in a cookie
// while they sign in: back from Steam, the API sends them to `/faceit` again when it finds it
// (`GO_COOKIE` in `apps/api/src/untraded_api/auth.py`).

import type { Me } from "./api";

export const FACEIT_PATH = "/faceit";
const FACEIT_STEP = "/welcome?play=faceit";

/** Where to go once signed in. One known value, nothing read from an address. */
export const GO_COOKIE = "untraded_go";
const GO_FACEIT = "faceit";

export function waitsForFaceit(cookie: string | undefined): boolean {
  return cookie === GO_FACEIT;
}

/**
 * What `/faceit` answers:
 * - to a player signed in, the steps, dropping the cookie: it is there;
 * - signed out, the home page, with the cookie. In the public demo too, whose account has no first
 *   steps: whoever looks at it has yet to sign in;
 * - when the API did not answer (`undefined`), the steps' own page, which says so and leads there
 *   once it is back. With the cookie, as they may be signed out.
 */
export function faceitAnswer(me: Pick<Me, "demo"> | null | undefined): {
  location: string;
  cookie: string | null;
} {
  if (me === undefined) return { location: FACEIT_STEP, cookie: GO_FACEIT };
  if (me === null || me.demo) return { location: "/", cookie: GO_FACEIT };
  return { location: FACEIT_STEP, cookie: null };
}
