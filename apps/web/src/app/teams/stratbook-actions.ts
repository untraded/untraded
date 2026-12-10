// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  type ApiResult,
  createLineup,
  deleteLineup,
  deleteStratbookPlan,
  deleteTeamClip,
  type ExecInput,
  findExecs,
  findLineups,
  findStrats,
  refusalCode,
  type StratInput,
  saveStratbookPlan,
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
import {
  execWithClip,
  type PlanError,
  type PlanField,
  type PlanNotice,
  type PlanType,
  planError,
  planErrorField,
  planNoticeParam,
  planType,
  readExec,
  readStrat,
  stratWithClip,
} from "@/lib/stratbook-plans";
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

// --- Strats and execs ---------------------------------------------------------------------------
//
// The same writes for a strat and an exec ("plans"): the element whole, its clip read from the API
// first since no form holds it. The map is the page's and does not change with an edit.

function planErrorOf(result: ApiResult): PlanError {
  return planError(refusalCode(result), result.status);
}

/** The plan as the API keeps it, with what a write that only changes its clip sends back.
 * `undefined` when the API could not be read (nothing is known), `null` when the plan is gone. */
async function keptPlan(
  slug: string,
  type: PlanType,
  map: string,
  id: string,
): Promise<
  | { clipId: string | null; withClip: (clip: string | null) => StratInput | ExecInput }
  | null
  | undefined
> {
  if (type === "strat") {
    const strats = await findStrats(slug, map);
    if (!strats) return undefined;
    const kept = strats.find((s) => s.id === id);
    return kept ? { clipId: kept.clip_id, withClip: (clip) => stratWithClip(kept, clip) } : null;
  }
  const execs = await findExecs(slug, map);
  if (!execs) return undefined;
  const kept = execs.find((e) => e.id === id);
  return kept ? { clipId: kept.clip_id, withClip: (clip) => execWithClip(kept, clip) } : null;
}

/** Back to the stratbook, on the plan when given, with what happened said in its block. */
function backToPlan(
  slug: string,
  type: PlanType,
  map: string,
  id: string | null,
  notice: PlanNotice,
): never {
  revalidatePath(teamHref(slug, "stratbook"));
  const page = stratbookHref(slug, { map, [type]: id });
  redirect(`${page}&${planNoticeParam(notice)}#${type}s`);
}

/** What a plan's form shows after a refusal, and the field it is about; what was typed stays. */
export type PlanState = { error: PlanError | null; field: PlanField | null };

/**
 * Writes a strat or an exec (`type`): a new one on the form's map, or the whole of the one named
 * (`id`), which keeps its clip. Back to the element once written; a refusal comes back to the form
 * instead, so that nothing typed is lost.
 */
export async function savePlan(_: PlanState, formData: FormData): Promise<PlanState> {
  const failed: PlanState = { error: "failed", field: null };
  const slug = slugOf(formData);
  const type = planType(field(formData, "type"));
  const map = mapParam(field(formData, "map"));
  const id = field(formData, "id") ? idParam(field(formData, "id")) : undefined;
  if (!slug || !type || !map || id === null) return failed;
  let clipId: string | null = null;
  if (id) {
    const kept = await keptPlan(slug, type, map, id);
    if (kept === undefined) return failed;
    if (kept === null) return { error: `${type}_not_found`, field: null };
    clipId = kept.clipId;
  }
  const fields = {
    map,
    side: field(formData, "side"),
    site: field(formData, "site"),
    kind: field(formData, "kind"),
    title: field(formData, "title"),
    timing: field(formData, "timing"),
    notes: field(formData, "notes"),
    tags: field(formData, "tags"),
    video_url: field(formData, "video_url"),
    rows: field(formData, "rows"),
    steps: field(formData, "steps"),
  };
  const read = type === "strat" ? readStrat(fields, clipId) : readExec(fields, clipId);
  if (!read.ok) return { error: read.error, field: read.field };
  const result = await saveStratbookPlan(slug, type, id ?? null, read.plan);
  if (!result.ok) {
    const error = planErrorOf(result);
    return { error, field: planErrorField(error) };
  }
  const written = idParam((result.data as { id?: unknown } | null)?.id) ?? id ?? null;
  backToPlan(slug, type, map, written, { type, done: id ? "saved" : "created" });
}

/** Deletes a strat or an exec, after the page's confirmation: its clip goes with it. */
export async function removePlan(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const type = planType(field(formData, "type"));
  const map = mapParam(field(formData, "map"));
  const id = idParam(field(formData, "id"));
  if (!slug || !type || !map || !id) return;
  const result = await deleteStratbookPlan(slug, type, id);
  if (result.ok) backToPlan(slug, type, map, null, { type, done: "deleted" });
  // A plan already gone has no page to come back to.
  const error = planErrorOf(result);
  backToPlan(slug, type, map, error === `${type}_not_found` ? null : id, { type, error });
}

/** Takes the clip off a strat or an exec, after the page's confirmation: the API deletes it. */
export async function removePlanClip(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const type = planType(field(formData, "type"));
  const map = mapParam(field(formData, "map"));
  const id = idParam(field(formData, "id"));
  if (!slug || !type || !map || !id) return;
  const kept = await keptPlan(slug, type, map, id);
  if (kept === undefined) backToPlan(slug, type, map, id, { type, error: "failed" });
  if (kept === null) backToPlan(slug, type, map, null, { type, error: `${type}_not_found` });
  const result = await saveStratbookPlan(slug, type, id, kept.withClip(null));
  backToPlan(
    slug,
    type,
    map,
    id,
    result.ok ? { type, done: "clip_removed" } : { type, error: planErrorOf(result) },
  );
}

/**
 * Gives a strat or an exec the clip just sent, in place of the one it carried, as
 * `attachLineupClip` does for a lineup: it answers what went wrong, or `null`, and deletes a clip
 * the API refused to give the element, so that none is left that nothing carries.
 */
export async function attachPlanClip(
  planKind: string,
  slug: string,
  map: string,
  planId: string,
  clipId: string,
): Promise<PlanError | null> {
  const type = planType(planKind);
  const id = idParam(planId);
  const clip = idParam(clipId);
  const onMap = mapParam(map);
  if (typeof slug !== "string" || !SLUG.test(slug) || !type || !id || !clip || !onMap) {
    return "failed";
  }
  const team = slug.toLowerCase();
  const kept = await keptPlan(team, type, onMap, id);
  // The plans could not be read: nothing is known, so nothing is deleted.
  if (kept === undefined) return "failed";
  if (kept === null) {
    await deleteTeamClip(team, clip);
    return `${type}_not_found`;
  }
  const result = await saveStratbookPlan(team, type, id, kept.withClip(clip));
  if (result.ok) {
    revalidatePath(teamHref(team, "stratbook"));
    return null;
  }
  // Deleted only when the API said it refused the element, and never a clip another element
  // carries: an answer lost on the way (5xx, none) may hide a write that was kept.
  const error = planErrorOf(result);
  const refused = result.status >= 400 && result.status < 500;
  if (refused && error !== "clip_in_use" && error !== "clip_not_found") {
    await deleteTeamClip(team, clip);
  }
  return error;
}
