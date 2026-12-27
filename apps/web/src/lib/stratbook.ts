// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A team's stratbook on the site (`docs/contrat-api-stratbook.md` in the HQ): its lineups, by map.
// The API checks every permission and rule; these helpers mirror the rules so that a member is
// stopped before sending, and decide what the site agrees to show: a `setpos` command is copied
// to the clipboard and pasted in the game's console, a video link is opened in a new tab, so both
// are read again here, whatever the API returned. The strats and the execs of the same page have
// their rules in `stratbook-plans`; where the page stands (`StratbookView`) is read here for all.

import type { Lineup, LineupInput, StratbookMap } from "./api";
import { PUBLIC_API_PATH } from "./api-path";
import { teamHref } from "./teams";

/** The maps a stratbook covers: those the site has a radar for (`public/radars`). */
export const STRATBOOK_MAPS = [
  "de_mirage",
  "de_inferno",
  "de_nuke",
  "de_ancient",
  "de_anubis",
  "de_dust2",
  "de_train",
  "de_overpass",
  "de_vertigo",
  "de_cache",
] as const;
export const SIDES = ["T", "CT"] as const;
export const SITES = ["A", "B", "mid"] as const;
export const GRENADES = ["smoke", "flash", "molotov", "he"] as const;
export const THROWS = ["stand", "jump", "run", "walk", "runjump"] as const;
export const STRAT_KINDS = ["default", "pistol", "eco", "antieco", "force", "retake"] as const;
export type Side = (typeof SIDES)[number];
export type Site = (typeof SITES)[number];
export type Grenade = (typeof GRENADES)[number];
export type Throw = (typeof THROWS)[number];
export type StratKind = (typeof STRAT_KINDS)[number];

/** The limits the API enforces, mirrored on the form. */
export const TITLE_MAX = 80;
export const TEXT_MAX = 200;
export const SETPOS_MAX = 120;
export const VIDEO_URL_MAX = 300;

const MAP = /^[a-z0-9_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A map id from an address or a form: an id's characters only, or `null`. */
export function mapParam(value: unknown): string | null {
  return typeof value === "string" && MAP.test(value) ? value : null;
}

/** An element's id from an address or a form: a UUID, lower case, or `null`. */
export function idParam(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

function among<T extends string>(choices: readonly T[], value: unknown): T | null {
  return choices.find((c) => c === value) ?? null;
}

// --- `setpos` -----------------------------------------------------------------------------------

const NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const SETPOS = new RegExp(
  String.raw`^setpos\s+(${NUMBER})\s+(${NUMBER})\s+(${NUMBER})\s*;\s*setang\s+(${NUMBER})\s+(${NUMBER})(?:\s+(${NUMBER}))?\s*;?$`,
  "i",
);

/**
 * A `setpos x y z; setang pitch yaw [roll]` command as the site keeps and copies it: rebuilt from
 * its numbers alone, in one spelling. `null` for anything else (another command, a second one
 * after it, a word where a number goes) and for a command over 120 characters: what is copied to
 * the clipboard is pasted in the game's console, so nothing but this command ever gets there.
 */
export function cleanSetpos(text: string): string | null {
  const found = SETPOS.exec(text.trim());
  if (!found) return null;
  const [, x, y, z, pitch, yaw, roll] = found;
  const command = `setpos ${x} ${y} ${z}; setang ${pitch} ${yaw}${roll === undefined ? "" : ` ${roll}`}`;
  return command.length <= SETPOS_MAX ? command : null;
}

// --- The video link -----------------------------------------------------------------------------

/**
 * An external video address the site agrees to link: `https://` only, 300 characters at most, no
 * blank or control character, and one a browser reads as an address. `null` for anything else
 * (`http:`, `javascript:`, a relative path…). The site opens it in a new tab and never embeds it.
 */
export function cleanVideoUrl(text: string): string | null {
  const value = text.trim();
  // A host right after the scheme: a browser would read `https:///a` as the host `a`. No
  // backslash anywhere: a browser reads one as a slash.
  if (value.length > VIDEO_URL_MAX || !/^https:\/\/[^/?#@:]/.test(value)) return null;
  if (value.includes("\\")) return null;
  if (/[\s\p{Cc}\p{Cf}]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname ? value : null;
  } catch {
    return null;
  }
}

/** The host a video link really leads to, shown beside it (`youtube.com@evil.example` reads as
 * `evil.example`); `null` for an address the site does not link. */
export function videoHost(url: string): string | null {
  const clean = cleanVideoUrl(url);
  return clean ? new URL(clean).hostname.replace(/^www\./, "") : null;
}

// --- Texts --------------------------------------------------------------------------------------

/** A line of text as the API cleans it: blank space folded and trimmed, one written form (NFC).
 * `null` when it holds a control or format character, or is not between `min` and `max` long. */
export function cleanLine(text: string, min: number, max: number): string | null {
  const line = text.normalize("NFC").split(/\s+/).filter(Boolean).join(" ");
  if (/[\p{Cc}\p{Cf}]/u.test(line)) return null;
  const length = Array.from(line).length;
  return length >= min && length <= max ? line : null;
}

// --- Refusals -----------------------------------------------------------------------------------

/** The refusals a lineup's write can meet (§ 4 of the contract), each with its message
 * (`stratbook.errors`); `read_only` is the public demo's, `failed` anything else. */
export const LINEUP_ERRORS = [
  "team_not_found",
  "forbidden",
  "lineup_not_found",
  "clip_not_found",
  "clip_in_use",
  "stratbook_full",
  "map_invalid",
  "title_invalid",
  "text_invalid",
  "setpos_invalid",
  "url_invalid",
  "read_only",
  "failed",
] as const;
export type LineupError = (typeof LINEUP_ERRORS)[number];

/** Why a lineup's write was refused, as a code the page knows how to say: from the refusal's own
 * code (`refusalCode`) and its HTTP status. */
export function lineupError(raw: string | null, status: number): LineupError {
  const code = raw === "demo" ? "read_only" : raw;
  const known = LINEUP_ERRORS.find((e) => e === code);
  if (known) return known;
  return status === 403 ? "forbidden" : "failed";
}

/** A `?error=` value as the page reads it: one of `LINEUP_ERRORS`, else `failed`; none when
 * absent. */
export function shownError(value: unknown): LineupError | null {
  if (typeof value !== "string" || !value) return null;
  return LINEUP_ERRORS.find((e) => e === value) ?? "failed";
}

export const LINEUP_DONE = ["created", "saved", "deleted", "clip_removed"] as const;
export type LineupDone = (typeof LINEUP_DONE)[number];

export function shownDone(value: unknown): LineupDone | null {
  return LINEUP_DONE.find((d) => d === value) ?? null;
}

/** The field of the form a refusal is about, to mark it; `null` for the whole form. */
export function errorField(
  error: LineupError,
): "title" | "texts" | "setpos" | "video_url" | "place" | null {
  if (error === "title_invalid") return "title";
  if (error === "text_invalid") return "texts";
  if (error === "setpos_invalid") return "setpos";
  if (error === "url_invalid") return "video_url";
  if (error === "map_invalid") return "place";
  return null;
}

// --- The form -----------------------------------------------------------------------------------

/** What a lineup's form holds, as typed. */
export interface LineupFields {
  map: string;
  side: string;
  site: string;
  grenade: string;
  throw: string;
  title: string;
  from_text: string;
  aim_text: string;
  setpos: string;
  video_url: string;
}

/**
 * A lineup as the API takes it, from what the form holds: every rule of the contract checked, the
 * texts cleaned, the command rebuilt. The clip is not the form's: `clipId` is the one the lineup
 * already carries (a write replaces the whole element).
 */
export function readLineup(
  fields: LineupFields,
  clipId: string | null,
): { ok: true; lineup: LineupInput } | { ok: false; error: LineupError } {
  const map = mapParam(fields.map);
  const side = among(SIDES, fields.side);
  const site = among(SITES, fields.site);
  if (!map || !side || !site) return { ok: false, error: "map_invalid" };
  const grenade = among(GRENADES, fields.grenade);
  const thrown = among(THROWS, fields.throw);
  if (!grenade || !thrown) return { ok: false, error: "text_invalid" };
  const title = cleanLine(fields.title, 1, TITLE_MAX);
  if (title === null) return { ok: false, error: "title_invalid" };
  const from = cleanLine(fields.from_text, 0, TEXT_MAX);
  const aim = cleanLine(fields.aim_text, 0, TEXT_MAX);
  if (from === null || aim === null) return { ok: false, error: "text_invalid" };
  const setpos = fields.setpos.trim() ? cleanSetpos(fields.setpos) : null;
  if (fields.setpos.trim() && setpos === null) return { ok: false, error: "setpos_invalid" };
  const video = fields.video_url.trim() ? cleanVideoUrl(fields.video_url) : null;
  if (fields.video_url.trim() && video === null) return { ok: false, error: "url_invalid" };
  return {
    ok: true,
    lineup: {
      map,
      side,
      site,
      grenade,
      throw: thrown,
      title,
      from_text: from,
      aim_text: aim,
      setpos,
      clip_id: clipId,
      video_url: video,
    },
  };
}

/** A lineup as the API takes it back, unchanged but for its clip: attaching one, or removing it. */
export function withClip(lineup: Lineup, clipId: string | null): LineupInput {
  return {
    map: lineup.map,
    side: lineup.side,
    site: lineup.site,
    grenade: lineup.grenade,
    throw: lineup.throw,
    title: lineup.title,
    from_text: lineup.from_text,
    aim_text: lineup.aim_text,
    setpos: lineup.setpos,
    clip_id: clipId,
    video_url: lineup.video_url,
  };
}

// --- The page's address -------------------------------------------------------------------------

export type StratbookQuery = Record<string, string | string[] | undefined>;

/** Where the page stands, read from its address: the map, the lineups' filters, the lineup open
 * and the form shown. */
export interface StratbookView {
  map: string;
  side: Side | null;
  site: Site | null;
  grenade: Grenade | null;
  /** The lineup open (`?lineup=`). */
  lineup: string | null;
  /** The form shown: a new lineup (`?new=lineup`) or the open one's (`?edit=1`). */
  form: "new" | "edit" | null;
  /** The strats' filters (`?strat_side=`, `?kind=`), the strat open (`?strat=`) and its form
   * (`?new=strat`, `?edit=strat`). */
  stratSide: Side | null;
  kind: StratKind | null;
  strat: string | null;
  stratForm: "new" | "edit" | null;
  /** The execs' filters (`?exec_side=`, `?exec_site=`), the exec open (`?exec=`) and its form
   * (`?new=exec`, `?edit=exec`). */
  execSide: Side | null;
  execSite: Site | null;
  exec: string | null;
  execForm: "new" | "edit" | null;
}

/**
 * The maps the page offers, in the site's order: every map with something in it, the one asked
 * for, and for a member who edits every map of the stratbook, so that a first lineup can be
 * written anywhere. Counts are the API's, zero for a map it does not list.
 */
export function offeredMaps(
  maps: readonly StratbookMap[],
  canEdit: boolean,
  asked: string | null,
): StratbookMap[] {
  const known: readonly string[] = STRATBOOK_MAPS;
  const counted = new Map(maps.map((m) => [m.map, m]));
  const ids = [
    ...known.filter((id) => canEdit || id === asked || elements(counted.get(id)) > 0),
    // A map the API serves and the site does not know yet: after the others, as it comes.
    ...maps.filter((m) => !known.includes(m.map) && mapParam(m.map)).map((m) => m.map),
  ];
  return ids.map((id) => counted.get(id) ?? { map: id, lineups: 0, strats: 0, execs: 0 });
}

function elements(map: StratbookMap | undefined): number {
  return map ? map.lineups + map.strats + map.execs : 0;
}

/** The map the page opens on: the one asked for when the stratbook covers it, else the map with
 * the most in it, else the first offered. `null` when there is none to show. */
export function chosenMap(offered: readonly StratbookMap[], asked: string | null): string | null {
  if (asked && offered.some((m) => m.map === asked)) return asked;
  const fullest = [...offered].sort((a, b) => elements(b) - elements(a))[0];
  return fullest?.map ?? null;
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** The view an address asks for, on `map` (already chosen): anything unknown is left out. One
 * form at a time: a new element's, else the one `?edit=` names. */
export function viewOf(query: StratbookQuery, map: string): StratbookView {
  const lineup = idParam(one(query.lineup));
  const strat = idParam(one(query.strat));
  const exec = idParam(one(query.exec));
  const fresh = among(["lineup", "strat", "exec"] as const, one(query.new));
  const edit = fresh ? null : one(query.edit);
  return {
    map,
    side: among(SIDES, one(query.side)),
    site: among(SITES, one(query.site)),
    grenade: among(GRENADES, one(query.grenade)),
    lineup,
    form: fresh === "lineup" ? "new" : lineup && edit === "1" ? "edit" : null,
    stratSide: among(SIDES, one(query.strat_side)),
    kind: among(STRAT_KINDS, one(query.kind)),
    strat,
    stratForm: fresh === "strat" ? "new" : strat && edit === "strat" ? "edit" : null,
    execSide: among(SIDES, one(query.exec_side)),
    execSite: among(SITES, one(query.exec_site)),
    exec,
    execForm: fresh === "exec" ? "new" : exec && edit === "exec" ? "edit" : null,
  };
}

/** A view with every form closed, for a block that then opens its own: one form at a time. */
export function oneForm(view: StratbookView): StratbookView {
  return { ...view, form: null, stratForm: null, execForm: null };
}

/** The address of a team's stratbook in a view: the map always, the rest when set. */
export function stratbookHref(slug: string, view: Partial<StratbookView> = {}): string {
  const query = new URLSearchParams();
  if (view.map) query.set("map", view.map);
  if (view.side) query.set("side", view.side);
  if (view.site) query.set("site", view.site);
  if (view.grenade) query.set("grenade", view.grenade);
  // One form at a time, as `viewOf` reads it; a new element's form closes the open one of its kind.
  const fresh =
    view.form === "new"
      ? "lineup"
      : view.stratForm === "new"
        ? "strat"
        : view.execForm === "new"
          ? "exec"
          : null;
  if (view.form === "new") query.set("new", "lineup");
  else if (view.lineup) {
    query.set("lineup", view.lineup);
    if (view.form === "edit") query.set("edit", "1");
  }
  if (view.stratSide) query.set("strat_side", view.stratSide);
  if (view.kind) query.set("kind", view.kind);
  if (fresh === "strat") query.set("new", "strat");
  else if (view.strat) {
    query.set("strat", view.strat);
    if (!fresh && view.stratForm === "edit" && !query.has("edit")) query.set("edit", "strat");
  }
  if (view.execSide) query.set("exec_side", view.execSide);
  if (view.execSite) query.set("exec_site", view.execSite);
  if (fresh === "exec") query.set("new", "exec");
  else if (view.exec) {
    query.set("exec", view.exec);
    if (!fresh && view.execForm === "edit" && !query.has("edit")) query.set("edit", "exec");
  }
  const rest = query.toString();
  return `${teamHref(slug, "stratbook")}${rest ? `?${rest}` : ""}`;
}

/** The lineups the site knows how to show: those whose side, site, grenade and throw are of the
 * contract's lists. One with a value from a newer API is left out, never drawn from a key the
 * site has no word or icon for. */
export function knownLineups<T extends Pick<Lineup, "side" | "site" | "grenade" | "throw">>(
  lineups: readonly T[],
): T[] {
  return lineups.filter(
    (l) =>
      among(SIDES, l.side) !== null &&
      among(SITES, l.site) !== null &&
      among(GRENADES, l.grenade) !== null &&
      among(THROWS, l.throw) !== null,
  );
}

/** The lineups a view's filters keep, in the order given (the API's: latest first). */
export function filterLineups<T extends Pick<Lineup, "side" | "site" | "grenade">>(
  lineups: readonly T[],
  view: Pick<StratbookView, "side" | "site" | "grenade">,
): T[] {
  return lineups.filter(
    (l) =>
      (!view.side || l.side === view.side) &&
      (!view.site || l.site === view.site) &&
      (!view.grenade || l.grenade === view.grenade),
  );
}

// --- Clips --------------------------------------------------------------------------------------

/** What the file picker offers; the API reads the format from the first bytes, as `clipKind`. */
export const CLIP_ACCEPT = "video/mp4,video/webm,.mp4,.webm";
/** The limits of a clip when the API does not say them (`GET /teams/{slug}/clips`). */
export const CLIP_MAX_BYTES = 30_000_000;
export const CLIP_MAX_SECONDS = 30;

/** A clip's format from its first bytes, as the API reads it: MP4 (`ftyp` at byte 4) or WebM (the
 * EBML header). `null` for anything else, whatever the file is called. */
export function clipKind(head: Uint8Array): "mp4" | "webm" | null {
  const at = (i: number) => head[i] ?? -1;
  if (at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70) return "mp4";
  if (at(0) === 0x1a && at(1) === 0x45 && at(2) === 0xdf && at(3) === 0xa3) return "webm";
  return null;
}

/** Why a clip was not sent, as a message key: the API's reason, what the browser found before
 * sending (`too_long`), or what the status says. */
export const CLIP_SEND_ERRORS = [
  "off",
  "demo",
  "team_not_found",
  "team_consent_required",
  "forbidden",
  "too_large",
  "not_a_video",
  "too_long",
  "title_invalid",
  "quota_count",
  "quota_bytes",
  "quota_day",
  "busy",
  "disk_full",
  "network",
  "unknown",
] as const;
export type ClipSendError = (typeof CLIP_SEND_ERRORS)[number];

/** The failure of `POST /api/teams/{slug}/clips`, from its status and body (`{detail: {reason}}`,
 * or the code alone as the team routes send it). */
export function clipSendError(status: number, body: string): ClipSendError {
  let detail: unknown = null;
  try {
    detail = (JSON.parse(body) as { detail?: unknown }).detail;
  } catch {
    detail = null;
  }
  const reason = typeof detail === "string" ? detail : (detail as { reason?: unknown })?.reason;
  const known = CLIP_SEND_ERRORS.find((e) => e === reason);
  if (known && known !== "network" && known !== "unknown" && known !== "too_long") return known;
  if (status === 413) return "too_large";
  if (status === 403) return "forbidden";
  if (status === 404) return "team_not_found";
  if (status === 507) return "disk_full";
  if (status === 503) return "off";
  if (status === 0 || status === 502 || status === 504) return "network";
  return "unknown";
}

/** Why sending a clip is closed before trying (`refusal` of the clips' list), as a message key;
 * a list the API could not give reads as `off`: the rest of the lineup works without. */
export function clipRefusal(list: { refusal: string | null } | null): ClipSendError | null {
  if (!list) return "off";
  if (list.refusal === null) return null;
  return CLIP_SEND_ERRORS.find((e) => e === list.refusal) ?? "unknown";
}

/** Why the worker rejected a clip, as a message key (`stratbook.clip.rejected`). */
export const CLIP_REJECTIONS = [
  "not_a_video",
  "corrupt",
  "unsupported_codec",
  "too_long",
  "bad_dimensions",
  "failed",
] as const;
export type ClipRejection = (typeof CLIP_REJECTIONS)[number];

export function clipRejection(reason: string | null | undefined): ClipRejection {
  return CLIP_REJECTIONS.find((r) => r === reason) ?? "failed";
}

/** A clip's address on the site, by the relay: the video, or its thumbnail. */
export function clipSrc(slug: string, clipId: string, part?: "thumbnail"): string | null {
  const id = idParam(clipId);
  if (!id) return null;
  return `${PUBLIC_API_PATH}/teams/${encodeURIComponent(slug)}/clips/${id}${part ? `/${part}` : ""}`;
}
