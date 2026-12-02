// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Signup } from "./api";

/** The words of a link to Steam's sign-in from the demo (in the `demo` messages): join the beta
 * when it is open, ask for a place when it is full, ask for an invitation otherwise. */
export function signupLink(signup: Signup): "join" | "askPlace" | "invite" {
  if (signup.mode !== "open") return "invite";
  return signup.full ? "askPlace" : "join";
}
