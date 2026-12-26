// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Sending demos, the parts that do not need a browser (tested): which files are demos, the
// date to suggest, what a refusal of `POST /uploads` means, and what it changes for the files
// still to go.

import type { UploadRefusal } from "./api";

/** The demo files the API takes (`untraded.demofile`); FACEIT's are `.dem.zst`. */
export const DEMO_SUFFIXES = [".dem.bz2", ".dem.gz", ".dem.zst", ".dem"] as const;

/** The upload page for a player who comes to send a file: the form comes first, whatever the page
 * says above it otherwise. An anchor would not do: what is above it grows once the page is there. */
export const SEND_FILES = "/upload?files=first";

/** The id of the button that opens the choice of files, for the one of the steps on this page. */
export const CHOOSE_FILES = "choose-files";

/** Why the form takes no file now, though the server takes some; `null` when it does (after
 * `busy`, the files chosen wait). */
export function formClosed(
  refusal: UploadRefusal | null | undefined,
): "consent" | "quota" | "disk_full" | null {
  return refusal === "consent" || refusal === "quota" || refusal === "disk_full" ? refusal : null;
}

/** What the file picker offers: `.dem.zst` files only show under their last extension. */
export const ACCEPT = ".dem,.bz2,.gz,.zst";

/** How long a match lasts, about: a demo file is written when the match ends. */
export const MATCH_MINUTES = 45;

export function isDemoName(name: string): boolean {
  const lower = name.toLowerCase();
  return DEMO_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** How a file of each kind starts (`untraded.demofile`): a CS2 demo, or a compressed one. */
const HEADS: readonly [string, readonly number[]][] = [
  [".dem.bz2", [0x42, 0x5a, 0x68]],
  [".dem.gz", [0x1f, 0x8b]],
  [".dem.zst", [0x28, 0xb5, 0x2f, 0xfd]],
  [".dem", [0x50, 0x42, 0x44, 0x45, 0x4d, 0x53, 0x32, 0x00]],
];
/** How many bytes `startsLikeADemo` needs. */
export const HEAD_BYTES = 8;

/** Whether a file starts as its name says: the API refuses the others as soon as it sees them,
 * which a browser still sending may read as a lost connection. */
export function startsLikeADemo(name: string, head: Uint8Array): boolean {
  const lower = name.toLowerCase();
  const expected = HEADS.find(([suffix]) => lower.endsWith(suffix))?.[1];
  return expected?.every((byte, i) => head[i] === byte) ?? false;
}

/** A FACEIT match id, as FACEIT names its demo files (`1-<uuid>-1-1.dem.zst`). */
const FACEIT_ID = /1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The FACEIT match a demo file comes from, read from its name; `null` when it says none. */
export function faceitMatchId(name: string): string | null {
  return FACEIT_ID.exec(name)?.[0].toLowerCase() ?? null;
}

/** When the match started, guessed from when its file was written, never in the future. */
export function guessPlayedAt(lastModified: number, now: number): Date {
  return new Date(Math.min(lastModified, now) - MATCH_MINUTES * 60_000);
}

/** A date as a `datetime-local` input shows it, in the browser's time zone. */
export function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A `datetime-local` value (the browser's time zone) as an instant the API takes; `null` when
 * empty or invalid. */
export function fromLocalInput(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Why a send failed, as a message key: the API's reason, or what the status says. */
export type SendError =
  | "not_a_demo"
  | "too_large"
  | "consent"
  | "quota"
  | "busy"
  | "disk_full"
  | "off"
  | "date"
  | "network"
  | "signed_out"
  /** The file can no longer be read: moved, deleted or changed since it was chosen. */
  | "unread"
  | "unknown"
  /** A team's upload only: the role may not send, the roster cannot pass the rule, or the
   * sender is no longer a member. */
  | "forbidden"
  | "not_enough_roster"
  /** Fewer than 3 of the roster accepted the team's agreement; or the sender has yet to. */
  | "roster_not_agreed"
  | "team_consent_required"
  | "team_not_found";

const REASONS = new Set<string>([
  "not_a_demo",
  "too_large",
  "consent",
  "quota",
  "busy",
  "disk_full",
  "forbidden",
  "not_enough_roster",
  "roster_not_agreed",
  "team_consent_required",
  "team_not_found",
]);

/** The failure of `POST /api/uploads`, from its status and body (`{detail: {reason}}`). */
export function sendError(status: number, body: string): SendError {
  let detail: unknown = null;
  try {
    detail = (JSON.parse(body) as { detail?: unknown }).detail;
  } catch {
    detail = null;
  }
  const { reason, field } = (detail ?? {}) as { reason?: unknown; field?: unknown };
  if (typeof reason === "string" && REASONS.has(reason)) return reason as SendError;
  if (field === "played_at") return "date";
  if (status === 401) return "signed_out";
  if (status === 413) return "too_large";
  if (status === 403) return "forbidden";
  if (status === 404) return "team_not_found";
  if (status === 409) return "consent";
  if (status === 507) return "disk_full";
  if (status === 503) return "off";
  if (status === 0 || status === 502 || status === 504) return "network";
  return "unknown";
}

export const MODES = ["faceit", "esea", "scrim"] as const;
export type Mode = (typeof MODES)[number];

/** Where one of the files chosen is at.
 * - `ready`: to send, its mode and date still open; with an `error`, a try that did not go through;
 * - `waiting`: its turn comes after the others; `held`: it goes once an analysis ends;
 * - `sending`; then `received`, or `refused` for good: another try would change nothing. */
export type FileState = "ready" | "waiting" | "held" | "sending" | "received" | "refused";

export interface ChosenFile {
  id: number;
  file: File;
  mode: Mode;
  /** The match's start, as the `datetime-local` input holds it. */
  date: string;
  /** Where that date comes from: the file (a guess), FACEIT, or the player. */
  dateFrom: "file" | "faceit" | "player";
  state: FileState;
  error: SendError | null;
  /** The bytes sent so far. */
  sent: number;
}

/** Why a file is refused before it is sent, if it is. */
export function refusedHere(name: string, size: number, maxBytes: number): SendError | null {
  if (!isDemoName(name)) return "not_a_demo";
  return size > maxBytes ? "too_large" : null;
}

/** Whether two files chosen are one: the same demo picked twice is sent once. */
export function sameFile(a: File, b: File): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

/** What a failed send means for its file and the ones after it:
 * - `refused`: this file will never pass; the next one may;
 * - `skip`: this one can be tried again later (its date to correct, a server error); the next goes;
 * - `hold`: too many analyses under way: the same file again, once one ended;
 * - `stop`: the others would fail alike (the day's limit, the consent, the connection). */
export function afterError(error: SendError): "refused" | "skip" | "hold" | "stop" {
  switch (error) {
    case "not_a_demo":
    case "too_large":
    case "unread":
      return "refused";
    case "date":
    case "unknown":
      return "skip";
    case "busy":
      return "hold";
    default:
      return "stop";
  }
}

/** How the files ended: received, refused, and those that did not go. */
export function tally(files: readonly Pick<ChosenFile, "state">[]) {
  const count = (state: FileState) => files.filter((f) => f.state === state).length;
  const received = count("received");
  const refused = count("refused");
  return { received, refused, unsent: files.length - received - refused };
}
