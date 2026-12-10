// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The strats and the execs of a team's stratbook (`docs/contrat-api-stratbook.md` in the HQ), which
// the site calls "plans" where the two share a rule: an ordered list of rows (a strat's steps, an
// exec's tasks), each for a role in the game, a player of the roster or the whole team. The API
// checks every permission and rule; these helpers mirror the rules so that a member is stopped
// before sending, with the field the refusal is about.

import type { Exec, ExecInput, Strat, StratInput, Who, WhoInput } from "./api";
import { parseTags } from "./review";
import {
  cleanLine,
  cleanVideoUrl,
  idParam,
  mapParam,
  SIDES,
  SITES,
  STRAT_KINDS,
  type StratbookView,
  TEXT_MAX,
  TITLE_MAX,
} from "./stratbook";

export const PLAN_TYPES = ["strat", "exec"] as const;
export type PlanType = (typeof PLAN_TYPES)[number];

/** The roles in the game a step or a task can be given to. */
export const GAME_ROLES = [
  "igl",
  "entry",
  "awp",
  "support",
  "lurker",
  "anchor",
  "rotator",
] as const;
export type GameRole = (typeof GAME_ROLES)[number];

/** The limits the API enforces, mirrored on the forms. */
export const ROWS_MAX = 12;
export const NOTES_MAX = 2000;
export const TAGS_MAX = 8;
export const TAG_MAX = 24;
export const TIMING_MAX = 40;

function among<T extends string>(choices: readonly T[], value: unknown): T | null {
  return choices.find((c) => c === value) ?? null;
}

export function planType(value: unknown): PlanType | null {
  return among(PLAN_TYPES, value);
}

// --- Who a row is for ---------------------------------------------------------------------------

/** Who a row is for as a form's value: empty for the whole team, `role:<role>`, `player:<id>`. */
export function whoValue(who: Who | WhoInput): string {
  if (!who) return "";
  return who.kind === "role" ? `role:${who.role}` : `player:${who.user_id}`;
}

/** A form's value back as the API takes it: a role of the contract's list, a player by their id,
 * or `null` for the whole team. `undefined` for anything else. */
export function readWho(value: string): WhoInput | undefined {
  if (value === "") return null;
  const [kind, rest] = [value.slice(0, value.indexOf(":")), value.slice(value.indexOf(":") + 1)];
  if (kind === "role") {
    const role = among(GAME_ROLES, rest);
    return role ? { kind: "role", role } : undefined;
  }
  const id = kind === "player" ? idParam(rest) : null;
  return id ? { kind: "player", user_id: id } : undefined;
}

/**
 * The players a form offers: the roster's, then those the element already names who have left it
 * (`former`), whom the API still accepts on that element, under the name it kept.
 */
export function playerChoices(
  roster: readonly { user_id: string; name: string }[],
  named: readonly Who[],
): { user_id: string; name: string; former: boolean }[] {
  const choices: { user_id: string; name: string; former: boolean }[] = [];
  const add = (user_id: string, name: string, former: boolean) => {
    const id = idParam(user_id);
    if (id && !choices.some((c) => c.user_id === id)) choices.push({ user_id: id, name, former });
  };
  for (const player of roster) add(player.user_id, player.name, false);
  for (const who of named) if (who?.kind === "player") add(who.user_id, who.name, true);
  return choices;
}

// --- Refusals -----------------------------------------------------------------------------------

/** The refusals a strat's or an exec's write can meet (§ 4 of the contract), each with its
 * message (`stratbook.planErrors`); `read_only` is the public demo's, `failed` anything else. */
export const PLAN_ERRORS = [
  "team_not_found",
  "forbidden",
  "strat_not_found",
  "exec_not_found",
  "clip_not_found",
  "clip_in_use",
  "stratbook_full",
  "map_invalid",
  "title_invalid",
  "text_invalid",
  "url_invalid",
  "who_invalid",
  "lineup_invalid",
  "read_only",
  "failed",
] as const;
export type PlanError = (typeof PLAN_ERRORS)[number];

/** Why a write was refused, as a code the page knows how to say: from the refusal's own code
 * (`refusalCode`) and its HTTP status. */
export function planError(raw: string | null, status: number): PlanError {
  const code = raw === "demo" ? "read_only" : raw;
  const known = PLAN_ERRORS.find((e) => e === code);
  if (known) return known;
  return status === 403 ? "forbidden" : "failed";
}

/** The part of the form a refusal is about, to mark it; `null` for the whole form. */
export type PlanField =
  | "title"
  | "place"
  | "rows"
  | "steps"
  | "notes"
  | "tags"
  | "timing"
  | "video_url";

/** The field a refusal of the API is about, when its code says it. A `text_invalid` from the API
 * names no field: the form's own reading (`readStrat`, `readExec`) does. */
export function planErrorField(error: PlanError): PlanField | null {
  if (error === "title_invalid") return "title";
  if (error === "map_invalid") return "place";
  if (error === "url_invalid") return "video_url";
  if (error === "who_invalid" || error === "lineup_invalid") return "rows";
  return null;
}

export const PLAN_DONE = ["created", "saved", "deleted", "clip_removed"] as const;
export type PlanDone = (typeof PLAN_DONE)[number];

/** What happened to a strat or an exec, as the address carries it back to the page
 * (`?done=strat.saved`, `?error=exec.forbidden`). */
export type PlanNotice = { type: PlanType; done: PlanDone } | { type: PlanType; error: PlanError };

export function planNoticeParam(notice: PlanNotice): string {
  return "done" in notice
    ? `done=${notice.type}.${notice.done}`
    : `error=${notice.type}.${notice.error}`;
}

/** The notice an address carries about a strat or an exec; `null` when it carries none (a
 * lineup's is the page's own: `shownDone`, `shownError`). An unknown error reads as `failed`. */
export function shownPlanNotice(done: unknown, error: unknown): PlanNotice | null {
  const split = (value: unknown): [PlanType, string] | null => {
    if (typeof value !== "string") return null;
    const type = planType(value.slice(0, value.indexOf(".")));
    return type ? [type, value.slice(value.indexOf(".") + 1)] : null;
  };
  const failed = split(error);
  if (failed) {
    return { type: failed[0], error: PLAN_ERRORS.find((e) => e === failed[1]) ?? "failed" };
  }
  const went = split(done);
  const known = went && PLAN_DONE.find((d) => d === went[1]);
  return went && known ? { type: went[0], done: known } : null;
}

// --- The forms ----------------------------------------------------------------------------------

/** A row as a form holds it: who it is for (`whoValue`), its text, and for an exec's task the id
 * of the lineup thrown (empty for none). */
export interface PlanRow {
  who: string;
  text: string;
  lineup: string;
}

/** What a strat's or an exec's form holds, as typed; `rows` and `steps` are JSON (`PlanRow[]`,
 * `string[]`), as the form sends its lists. A strat has no site, timing or `steps` of its own; an
 * exec no kind or tags. */
export interface PlanFields {
  map: string;
  side: string;
  site: string;
  kind: string;
  title: string;
  timing: string;
  notes: string;
  tags: string;
  video_url: string;
  rows: string;
  steps: string;
}

type Refused = { ok: false; error: PlanError; field: PlanField | null };
const refuse = (error: PlanError, field: PlanField | null): Refused => ({
  ok: false,
  error,
  field,
});

/** A form's list back from its JSON: an array of at most 50 entries, or `null`. */
function listOf(json: string): unknown[] | null {
  try {
    const list: unknown = JSON.parse(json || "[]");
    return Array.isArray(list) && list.length <= 50 ? list : null;
  } catch {
    return null;
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * The rows a form sent, as the API takes them. A row left wholly empty is dropped (a form starts
 * with one); any other needs a text of 1 to 200 characters, a `who` of the contract and, when it
 * names a lineup, an id. 12 rows at most.
 */
function readRows(
  json: string,
): { ok: true; rows: { who: WhoInput; text: string; lineup_id: string | null }[] } | Refused {
  const list = listOf(json);
  if (!list) return refuse("text_invalid", "rows");
  const rows: { who: WhoInput; text: string; lineup_id: string | null }[] = [];
  for (const entry of list) {
    const row = (entry ?? {}) as Partial<Record<keyof PlanRow, unknown>>;
    const [who, lineup] = [text(row.who), text(row.lineup)];
    if (!text(row.text).trim() && !who && !lineup) continue;
    const line = cleanLine(text(row.text), 1, TEXT_MAX);
    if (line === null) return refuse("text_invalid", "rows");
    const read = readWho(who);
    if (read === undefined) return refuse("who_invalid", "rows");
    const lineupId = lineup ? idParam(lineup) : null;
    if (lineup && !lineupId) return refuse("lineup_invalid", "rows");
    rows.push({ who: read, text: line, lineup_id: lineupId });
  }
  return rows.length <= ROWS_MAX ? { ok: true, rows } : refuse("text_invalid", "rows");
}

/** Notes as the API cleans them: line ends as `\n`, trimmed. `null` when they hold a control or
 * format character (but a line end or a tab), or are over 2,000 characters. */
export function cleanNotes(notes: string): string | null {
  // Refused on its raw length first, and trimmed by hand: a pattern anchored at the end is slow
  // on a long run of blanks.
  if (notes.length > NOTES_MAX * 4) return null;
  const lines = notes.replace(/\r\n?/g, "\n");
  const blank = (at: number) => " \t\n".includes(lines.charAt(at));
  let [start, end] = [0, lines.length];
  while (start < end && blank(start)) start += 1;
  while (end > start && blank(end - 1)) end -= 1;
  const cleaned = lines.slice(start, end);
  if (/[\p{Cc}\p{Cf}]/u.test(cleaned.replace(/[\n\t]/g, ""))) return null;
  return Array.from(cleaned).length <= NOTES_MAX ? cleaned : null;
}

/** The longest a field may come in, as typed, before anything reads it: several times what the
 * contract keeps, so that an honest form never meets it and a huge one costs nothing to refuse. */
const RAW_MAX: Record<keyof PlanFields, number> = {
  map: 64,
  side: 8,
  site: 8,
  kind: 16,
  title: TITLE_MAX * 4,
  timing: TIMING_MAX * 4,
  notes: NOTES_MAX * 4,
  tags: TAGS_MAX * TAG_MAX * 4,
  video_url: 2000,
  rows: ROWS_MAX * 2000,
  steps: ROWS_MAX * 2000,
};
/** The part of the form an over-long field belongs to, with the refusal said for it. */
const RAW_REFUSAL: Partial<Record<keyof PlanFields, [PlanError, PlanField]>> = {
  title: ["title_invalid", "title"],
  timing: ["text_invalid", "timing"],
  notes: ["text_invalid", "notes"],
  tags: ["text_invalid", "tags"],
  video_url: ["url_invalid", "video_url"],
  rows: ["text_invalid", "rows"],
  steps: ["text_invalid", "steps"],
};

/** What a strat and an exec share, read from the form. */
function readCommon(fields: PlanFields) {
  for (const name of Object.keys(RAW_MAX) as (keyof PlanFields)[]) {
    if (typeof fields[name] !== "string" || fields[name].length > RAW_MAX[name]) {
      const [error, field] = RAW_REFUSAL[name] ?? ["map_invalid", "place"];
      return refuse(error, field);
    }
  }
  const map = mapParam(fields.map);
  const side = among(SIDES, fields.side);
  if (!map || !side) return refuse("map_invalid", "place");
  const title = cleanLine(fields.title, 1, TITLE_MAX);
  if (title === null) return refuse("title_invalid", "title");
  const rows = readRows(fields.rows);
  if (!rows.ok) return rows;
  const notes = cleanNotes(fields.notes);
  if (notes === null) return refuse("text_invalid", "notes");
  const video = fields.video_url.trim() ? cleanVideoUrl(fields.video_url) : null;
  if (fields.video_url.trim() && video === null) return refuse("url_invalid", "video_url");
  return { ok: true as const, map, side, title, rows: rows.rows, notes, video_url: video };
}

/**
 * A strat as the API takes it, from what the form holds: every rule of the contract checked, the
 * texts cleaned, the tags read from a comma separated line. The clip is not the form's: `clipId`
 * is the one the strat already carries (a write replaces the whole element).
 */
export function readStrat(
  fields: PlanFields,
  clipId: string | null,
): { ok: true; plan: StratInput } | Refused {
  const common = readCommon(fields);
  if (!common.ok) return common;
  const kind = among(STRAT_KINDS, fields.kind);
  if (!kind) return refuse("text_invalid", null);
  const tags = parseTags(fields.tags).map((tag) => cleanLine(tag, 1, TAG_MAX));
  if (tags.length > TAGS_MAX || tags.some((tag) => tag === null)) {
    return refuse("text_invalid", "tags");
  }
  return {
    ok: true,
    plan: {
      map: common.map,
      side: common.side,
      kind,
      title: common.title,
      steps: common.rows.map(({ who, text: line }) => ({ who, text: line })),
      notes: common.notes,
      tags: tags as string[],
      clip_id: clipId,
      video_url: common.video_url,
    },
  };
}

/** An exec as the API takes it, from what the form holds; its clip kept, as a strat's. */
export function readExec(
  fields: PlanFields,
  clipId: string | null,
): { ok: true; plan: ExecInput } | Refused {
  const common = readCommon(fields);
  if (!common.ok) return common;
  const site = among(SITES, fields.site);
  if (!site) return refuse("map_invalid", "place");
  const timing = cleanLine(fields.timing, 0, TIMING_MAX);
  if (timing === null) return refuse("text_invalid", "timing");
  const list = listOf(fields.steps);
  if (!list) return refuse("text_invalid", "steps");
  const steps = list
    .map(text)
    .filter((step) => step.trim())
    .map((step) => cleanLine(step, 1, TEXT_MAX));
  if (steps.length > ROWS_MAX || steps.some((step) => step === null)) {
    return refuse("text_invalid", "steps");
  }
  return {
    ok: true,
    plan: {
      map: common.map,
      side: common.side,
      site,
      title: common.title,
      timing,
      tasks: common.rows,
      steps: steps as string[],
      notes: common.notes,
      clip_id: clipId,
      video_url: common.video_url,
    },
  };
}

function whoInput(who: Who): WhoInput {
  if (!who) return null;
  return who.kind === "role"
    ? { kind: "role", role: who.role }
    : { kind: "player", user_id: who.user_id };
}

/** A strat as the API takes it back, unchanged but for its clip: attaching one, or removing it. */
export function stratWithClip(strat: Strat, clipId: string | null): StratInput {
  return {
    map: strat.map,
    side: strat.side,
    kind: strat.kind,
    title: strat.title,
    steps: strat.steps.map((step) => ({ who: whoInput(step.who), text: step.text })),
    notes: strat.notes,
    tags: strat.tags,
    clip_id: clipId,
    video_url: strat.video_url,
  };
}

/** The same for an exec. */
export function execWithClip(exec: Exec, clipId: string | null): ExecInput {
  return {
    map: exec.map,
    side: exec.side,
    site: exec.site,
    title: exec.title,
    timing: exec.timing,
    tasks: exec.tasks.map((task) => ({
      who: whoInput(task.who),
      text: task.text,
      lineup_id: task.lineup_id,
    })),
    steps: exec.steps,
    notes: exec.notes,
    clip_id: clipId,
    video_url: exec.video_url,
  };
}

// --- The lists ----------------------------------------------------------------------------------

function knownWho(rows: readonly { who: Who }[]): boolean {
  return rows.every(({ who }) => {
    if (who === null) return true;
    if (who.kind === "role") return among(GAME_ROLES, who.role) !== null;
    return who.kind === "player" && idParam(who.user_id) !== null && typeof who.name === "string";
  });
}

/** The strats the site knows how to show: those whose side, kind and roles are of the contract's
 * lists, as `knownLineups` does. One with a value from a newer API is left out, never drawn from
 * a key the site has no word for, nor rewritten by a form that cannot hold it. */
export function knownStrats<T extends Pick<Strat, "side" | "kind" | "steps">>(
  strats: readonly T[],
): T[] {
  return strats.filter(
    (s) =>
      among(SIDES, s.side) !== null && among(STRAT_KINDS, s.kind) !== null && knownWho(s.steps),
  );
}

export function knownExecs<T extends Pick<Exec, "side" | "site" | "tasks">>(
  execs: readonly T[],
): T[] {
  return execs.filter(
    (e) => among(SIDES, e.side) !== null && among(SITES, e.site) !== null && knownWho(e.tasks),
  );
}

/** The strats a view's filters keep, in the order given (the API's: latest first). */
export function filterStrats<T extends Pick<Strat, "side" | "kind">>(
  strats: readonly T[],
  view: Pick<StratbookView, "stratSide" | "kind">,
): T[] {
  return strats.filter(
    (s) => (!view.stratSide || s.side === view.stratSide) && (!view.kind || s.kind === view.kind),
  );
}

export function filterExecs<T extends Pick<Exec, "side" | "site">>(
  execs: readonly T[],
  view: Pick<StratbookView, "execSide" | "execSite">,
): T[] {
  return execs.filter(
    (e) =>
      (!view.execSide || e.side === view.execSide) && (!view.execSite || e.site === view.execSite),
  );
}
