// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a team asks before it opens to a member: the text of its agreement (`messages/*.json`,
// `teamAgreement.v<version>`), apart from the consent to the analysis (`consent.ts`). A member who
// has not given it, or not to the current version, sees nothing of the team but its name.

import type { WorkspaceRef } from "./api";
import { teamHref } from "./teams";

/** The code the API refuses such a member with, on every address of the team. */
export const AGREEMENT_REQUIRED = "team_consent_required";

/** Whether the player has yet to answer the team's agreement. */
export function awaitsAgreement(team: Pick<WorkspaceRef, "agreement_required">): boolean {
  return team.agreement_required === true;
}

/** Where one of the player's teams opens: its home, or its agreement until they gave it. */
export function teamEntry(team: Pick<WorkspaceRef, "slug" | "agreement_required">): string {
  return teamHref(team.slug, awaitsAgreement(team) ? "agreement" : undefined);
}

/** The agreement's page, when that is why the API refused to read a team's address; else `null`. */
export function agreementAsked(path: string, status: number, body: unknown): string | null {
  const slug = /^\/teams\/([^/?#]+)/.exec(path)?.[1];
  if (status !== 403 || !slug) return null;
  const detail = (body as { detail?: unknown } | null)?.detail;
  const code =
    typeof detail === "string" ? detail : (detail as { reason?: unknown } | null)?.reason;
  // The segment comes encoded from `api.ts`.
  return code === AGREEMENT_REQUIRED ? `/teams/${slug}/agreement` : null;
}

/** What a form says of the text: the version the player read, and whether they ticked the box. An
 * unticked box, or no version, agrees to nothing, whatever the browser let through. */
export function agreedVersion(form: FormData): string | null {
  const version = String(form.get("text_version") ?? "").trim();
  return form.get("agree") === "on" && version && version.length <= 64 ? version : null;
}
