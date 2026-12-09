// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  type ApiResult,
  createLineup,
  deleteLineup,
  deleteTeamClip,
  findLineups,
  refusalCode,
  updateLineup,
} from "@/lib/api";
import {
  idParam,
  type LineupDone,
  type LineupError,
  lineupError,
  mapParam,
  readLineup,
  stratbookHref,
  withClip,
} from "@/lib/stratbook";
import { teamHref } from "@/lib/teams";

// The writes of a team's lineups, as `docs/contrat-api-stratbook.md` (HQ) names them. Every id is
// checked here before it reaches an API path, and the element is read by the contract's rules
// (`readLineup`); the API and the database check the permission and the rules again. A write
// sends the whole element: what the form does not hold (the clip) is read from the API first.

const SLUG = /^[a-z0-9-]{3,32}$/i;

function field(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "");
}

function slugOf(formData: FormData): string | null {
  const slug = field(formData, "slug").trim();
  return SLUG.test(slug) ? slug.toLowerCase() : null;
}

function errorOf(result: ApiResult): LineupError {
  return lineupError(refusalCode(result), result.status);
}

/** Back to the stratbook, on a lineup when given, with what happened. */
function back(
  slug: string,
  map: string,
  lineup: string | null,
  outcome: { done: LineupDone } | { error: LineupError },
): never {
  revalidatePath(teamHref(slug, "stratbook"));
  const page = stratbookHref(slug, { map, lineup });
  const query = "done" in outcome ? `done=${outcome.done}` : `error=${outcome.error}`;
  redirect(`${page}&${query}#notice`);
}

/** What the lineup's form shows after a refusal; what was typed stays in the form. */
export type LineupState = { error: LineupError | null };

/**
 * Writes a lineup: a new one on the form's map, or the whole of the one named (`id`), which keeps
 * its clip. Back to the lineup once written; a refusal comes back to the form instead, so that
 * nothing typed is lost.
 */
export async function saveLineup(_: LineupState, formData: FormData): Promise<LineupState> {
  const slug = slugOf(formData);
  const map = mapParam(field(formData, "map"));
  const id = field(formData, "id") ? idParam(field(formData, "id")) : undefined;
  if (!slug || !map || id === null) return { error: "failed" };
  let clipId: string | null = null;
  if (id) {
    const lineups = await findLineups(slug, map);
    // Not read (the API away) is not "deleted": nothing is known.
    if (!lineups) return { error: "failed" };
    const kept = lineups.find((l) => l.id === id);
    if (!kept) return { error: "lineup_not_found" };
    clipId = kept.clip_id;
  }
  const read = readLineup(
    {
      map,
      side: field(formData, "side"),
      site: field(formData, "site"),
      grenade: field(formData, "grenade"),
      throw: field(formData, "throw"),
      title: field(formData, "title"),
      from_text: field(formData, "from_text"),
      aim_text: field(formData, "aim_text"),
      setpos: field(formData, "setpos"),
      video_url: field(formData, "video_url"),
    },
    clipId,
  );
  if (!read.ok) return { error: read.error };
  const result = id
    ? await updateLineup(slug, id, read.lineup)
    : await createLineup(slug, read.lineup);
  if (!result.ok) return { error: errorOf(result) };
  const written = idParam((result.data as { id?: unknown } | null)?.id) ?? id ?? null;
  back(slug, map, written, { done: id ? "saved" : "created" });
}

/** Deletes a lineup, after the page's confirmation: its clip goes with it. */
export async function removeLineup(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const map = mapParam(field(formData, "map"));
  const id = idParam(field(formData, "id"));
  if (!slug || !map || !id) return;
  const result = await deleteLineup(slug, id);
  if (result.ok) back(slug, map, null, { done: "deleted" });
  // A lineup already gone has no page to come back to.
  const error = errorOf(result);
  back(slug, map, error === "lineup_not_found" ? null : id, { error });
}

/** Takes the clip off a lineup, after the page's confirmation: the API deletes the clip. */
export async function removeLineupClip(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const map = mapParam(field(formData, "map"));
  const id = idParam(field(formData, "id"));
  if (!slug || !map || !id) return;
  const lineups = await findLineups(slug, map);
  if (!lineups) back(slug, map, id, { error: "failed" });
  const kept = lineups.find((l) => l.id === id);
  if (!kept) back(slug, map, null, { error: "lineup_not_found" });
  const result = await updateLineup(slug, id, withClip(kept, null));
  back(slug, map, id, result.ok ? { done: "clip_removed" } : { error: errorOf(result) });
}

/**
 * Gives a lineup the clip just sent (`POST /api/teams/{slug}/clips`), in place of the one it
 * carried, which the API deletes. Called by the page once the file is received; it answers what
 * went wrong, or `null`. A clip the API refused to give the lineup is deleted, so that none is left
 * that nothing carries.
 */
export async function attachLineupClip(
  slug: string,
  map: string,
  lineupId: string,
  clipId: string,
): Promise<LineupError | null> {
  const id = idParam(lineupId);
  const clip = idParam(clipId);
  const onMap = mapParam(map);
  if (typeof slug !== "string" || !SLUG.test(slug) || !id || !clip || !onMap) return "failed";
  const team = slug.toLowerCase();
  const lineups = await findLineups(team, onMap);
  // The lineups could not be read: nothing is known, so nothing is deleted.
  if (!lineups) return "failed";
  const kept = lineups.find((l) => l.id === id);
  if (!kept) {
    await deleteTeamClip(team, clip);
    return "lineup_not_found";
  }
  const result = await updateLineup(team, id, withClip(kept, clip));
  if (result.ok) {
    revalidatePath(teamHref(team, "stratbook"));
    return null;
  }
  // Deleted only when the API said it refused the lineup, and never a clip another element
  // carries: an answer lost on the way (5xx, none) may hide a write that was kept.
  const error = errorOf(result);
  const refused = result.status >= 400 && result.status < 500;
  if (refused && error !== "clip_in_use" && error !== "clip_not_found") {
    await deleteTeamClip(team, clip);
  }
  return error;
}
