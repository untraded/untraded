// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Which modes a session and its reference hold, to name them. Pure (tested without a browser).

import type { SessionReport } from "./api";

type Reference = Pick<SessionReport["reference"], "kind" | "modes">;

/**
 * Why a session is compared with matches of other modes: `mode` when its own mode holds too few of
 * the player's, `session` when the session itself mixes modes, `level` when the players it is
 * compared with play in a mode that is not the session's. `null` when it is compared like for like
 * or with nothing, or when the modes are not known (a report computed before they were noted, an
 * API that predates them).
 */
export function whyOtherModes(
  reference: Reference,
  sessionModes: readonly string[] | undefined,
): "mode" | "session" | "level" | null {
  const modes = reference.modes ?? [];
  if (reference.kind === "none" || !modes.length || !sessionModes?.length) return null;
  if (reference.kind === "level") {
    return modes.some((mode) => sessionModes.includes(mode)) ? null : "level";
  }
  if (sessionModes.length > 1) return "session";
  return modes.length === 1 && modes[0] === sessionModes[0] ? null : "mode";
}

/** Whom a session is compared with, for the words of a verdict (`sessions.against`): the players of a
 * level, by their mode, or the player's own 30 days before it. `null` without a reference. */
export type Who = "self" | "faceit" | "premier";

export function whoOf({ kind, modes }: Reference): Who | null {
  if (kind === "none") return null;
  if (kind === "self") return "self";
  return modes?.[0] === "faceit" ? "faceit" : "premier";
}

/** Several names as a list in the reader's language: "FACEIT and Premier". */
export function listOf(names: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { type: "conjunction" }).format(names);
}
