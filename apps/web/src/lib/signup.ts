// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Signup } from "./api";

/** The words of a link to Steam's sign-in from the demo (in the `demo` messages): join the beta
 * when it is open, ask for a place when it is full, ask for an invitation when it needs one, and
 * only sign in when the API did not say. */
export function signupLink(signup: Signup): "join" | "askPlace" | "invite" | "signIn" {
  if (signup.mode === null) return "signIn";
  if (signup.mode === "invite") return "invite";
  return signup.full ? "askPlace" : "join";
}
