// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Which modes a session and its reference hold, to name them. Pure (tested without a browser).

import type { SessionReport } from "./api";

type Reference = Pick<SessionReport["reference"], "kind" | "modes">;

/**
 * Why a session is compared with the player's own matches of other modes too: `mode` when its own
 * mode holds too few of them, `session` when the session itself mixes modes. `null` when it is
 * compared like for like, with a level or with nothing, or when the modes are not known (a report
 * computed before they were noted, an API that predates them).
 */
export function whyOtherModes(
  reference: Reference,
  sessionModes: readonly string[] | undefined,
): "mode" | "session" | null {
  const modes = reference.modes ?? [];
  if (reference.kind !== "self" || !modes.length || !sessionModes?.length) return null;
  if (sessionModes.length > 1) return "session";
  return modes.length === 1 && modes[0] === sessionModes[0] ? null : "mode";
}

/** Several names as a list in the reader's language: "FACEIT and Premier". */
export function listOf(names: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
}
