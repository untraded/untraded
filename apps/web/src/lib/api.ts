// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The API, called from the server only: the session cookie is forwarded as is, and row-level
// security in the database decides what comes back (apps/api).

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getLocale } from "next-intl/server";
import { cache } from "react";
import { refusedAddress } from "@/lib/address";
import {
  type DemoTexts,
  demoTexts,
  shownText,
  translatePlaylist,
  translateReview,
  translateRounds,
  translateSummary,
} from "@/lib/demo-review";
import { filterParams, type MatchFilters, type MatchMode } from "@/lib/match-filters";
import type { Notifications } from "@/lib/notifications";
import { previousMatches } from "@/lib/self-norm";
import { agreementAsked } from "@/lib/team-agreement";
import {
  type DiscordLocale,
  type DiscordMode,
  readTeamDiscord,
  type TeamDiscord,
} from "@/lib/team-discord";
import { apiFilters } from "@/lib/team-rounds";

export const SESSION_COOKIE = "untraded_session";

/** How the web server reaches the API (in a container: the service name). */
export function internalApiUrl(): string {
  return (process.env.UNTRADED_API_INTERNAL_URL ?? "http://localhost:8000").replace(/\/$/, "");
}

export { PUBLIC_API_PATH } from "./api-path";

export interface Consent {
  text_version: string;
  /** Box 1, required: false means the player withdrew their consent. */
  analysis: boolean;
  /** Box 2, optional: their raw demos join the research corpus. */
  research_corpus: boolean;
  recorded_at: string;
}

/** How the collector follows the player's Valve matches. */
export interface MySource {
  enabled: boolean;
  last_success_at: string | null;
  /** `403`: their authentication code changed; `412`: the known share code is too old;
   * `unreadable`: the site's key no longer opens their stored code. */
  last_error: string | null;
}

export interface Me {
  id: string;
  steam_id: string;
  display_name: string;
  admin: boolean;
  /** The player's current consent; null before they give it. */
  consent: Consent | null;
  /** The current consent text: a consent naming another version must be given again. */
  consent_version: string;
  /** Null before they give their codes. */
  source: MySource | null;
  /** Whether this server can keep the codes. */
  can_add_source: boolean;
  /** The public demo account: anonymized matches, read-only (`/auth/demo`). */
  demo?: boolean;
  /** The player's workspaces: their own first, then their teams. Absent from an API that
   * predates teams. */
  workspaces?: WorkspaceRef[];
  /** Whether team mode is open on this instance (`UNTRADED_TEAMS`): closed, nobody creates or
   * joins a team, and the teams that exist stay readable. Absent from an API that predates the
   * setting, where it was always open. */
  teams_open?: boolean;
}

/** A workspace the player belongs to, with their role in it and what that role may do. */
export interface WorkspaceRef {
  id: string;
  kind: "personal" | "team";
  name: string;
  slug: string;
  /** The role's name: `owner`, `coach`, `player` and `viewer` are translated, any other shows
   * as is. */
  role: string;
  /** The role's permissions; `*` stands for all of them. None while `agreement_required`. */
  permissions: string[];
  /** The team waits for the player's agreement to its text: its pages are closed to them until
   * then (`/teams/{slug}/agreement`). Absent from an API that predates it. */
  agreement_required?: boolean;
}

/** A named permission of a team role (`*` grants them all). */
export type TeamPermission =
  | "*"
  | "matches.read"
  | "matches.upload"
  | "review.comment"
  | "review.manage"
  | "roster.edit"
  | "members.manage"
  | "settings.edit"
  | "team.delete"
  | "stratbook.edit"
  | "roles.manage"
  | "discord.manage";

export interface Role {
  id: string;
  name: string;
  permissions: string[];
}

export interface TeamMember {
  user_id: string;
  steam_id: string;
  display_name: string;
  role: Role;
  joined_at: string;
  roster: "starter" | "standin" | null;
  /** Whether the player shares their solo matches with the team: set for the player themself
   * only, `null` for everyone else. */
  share_solo: boolean | null;
  /** Whether they accepted the team's agreement: until then they see nothing of the team and count
   * for none of its matches. Told to who manages the members or the roster; `null` for the
   * others, who read `Team.waiting`. Absent from an API that predates it. */
  agreed?: boolean | null;
}

/** What a team asks its member to agree to: all they see of it until they do. */
export interface TeamAgreement {
  team_name: string;
  /** The player's role there. */
  role: string;
  /** The version of the text to agree to (`teamAgreement.v<version>` in the messages). */
  text_version: string;
  /** The version they agreed to before; null when they never did. */
  agreed_version: string | null;
  required: boolean;
  /** Whether they share their solo matches with the team, which they may stop without agreeing. */
  share_solo?: boolean;
}

export interface Team {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  my_role: Role;
  roles: Role[];
  /** The roster first (starters, then stand-ins), then the other members, by name. */
  members: TeamMember[];
  /** How many of them have yet to accept the team's agreement. */
  waiting?: number;
}

export interface TeamInvitation {
  id: string;
  role: Role;
  max_uses: number;
  uses: number;
  expires_at: string;
  created_at: string;
  /** In the answer that creates it only: the link is shown once, never read back. */
  token?: string;
}

/** What an invitation link shows before joining: nothing about the members. */
export interface InvitationPreview {
  team_name: string;
  role: string;
  expires_at: string;
  /** The version of the team's agreement that joining accepts. */
  text_version: string;
}

export interface AdminTeam {
  id: string;
  name: string;
  slug: string;
  members: number;
  created_at: string;
  /** The matches the team sent itself: deleting the team deletes them, unless they count for a
   * registered player or another source brought them. */
  sent_matches?: number;
  /** The public demo's team: removed by the worker (`remove-demo-team`), not from the admin. */
  demo?: boolean;
}

export type PlayerState = "invited" | "joined" | "consented" | "followed" | "paused" | "withdrawn";

export interface AdminPlayer {
  steam_id: string;
  display_name: string;
  state: PlayerState;
  invited_at: string | null;
  joined_at: string | null;
  last_seen_at: string | null;
  consent: Consent | null;
  source: (MySource & { id: string }) | null;
  /** Their analysed matches. */
  matches: number;
  last_match_at: string | null;
  /** An invented account of the demo (`import-demo`): a fake SteamID no one can sign in with. */
  demo: boolean;
}

/** A Steam account that signed in without an invitation and asked for one. */
export interface InvitationRequest {
  steam_id: string;
  /** The public Steam name, when the API could read it. */
  persona_name: string | null;
  requested_at: string;
}

export interface Health {
  database_bytes: number;
  /** Jobs by status (`queued`, `running`, `failed`...). */
  jobs: Record<string, number>;
  failed_jobs: { kind: string; attempts: number; error: string | null; at: string }[];
  /** Matches collected in the last 7 days, by status. */
  matches_7_days: Record<string, number>;
  sources: { total: number; paused: number; erroring: number };
  backups: {
    last: { name: string; at: string; bytes: number } | null;
    daily: number;
    weekly: number;
    /** What the off-site copy wrote, as is; null when there is none. */
    offsite: Record<string, unknown> | null;
  };
  disk: { total: number; free: number } | null;
  /**
   * The store's disk (demos and Parquet) and the worker's thresholds on it: downloads wait below
   * `min_free` (`UNTRADED_WORKER_MIN_FREE_GB`, 0 when off), and analyses below `parse_min_free`.
   * Null, or absent from an older API, without a store.
   */
  store_disk?: { total: number; free: number; min_free: number; parse_min_free: number } | null;
}

export interface PlayerLine {
  kills: number | null;
  deaths: number | null;
  adr: number | null;
  kast: number | null;
  hltv1: number | null;
  untraded_deaths: number | null;
  /** The Untraded Rating (beta): 1.00 = an average player of the corpus. */
  untraded: number | null;
  /** The Untraded Rating level: what the player is worth, on the same scale. */
  level?: number | null;
}

export type MatchStatus =
  | "pending"
  | "downloading"
  | "parsing"
  | "ready"
  | "failed"
  | "unavailable";
export type Result = "win" | "loss" | "tie";

export interface MatchSummary {
  id: string;
  played_at: string | null;
  ended_at: string | null;
  mode: string;
  status: MatchStatus;
  map: string | null;
  score_a: number | null;
  score_b: number | null;
  rounds_played: number | null;
  my_team: "A" | "B" | null;
  my_result: Result | null;
  my_line: PlayerLine | null;
}

/** What a list of matches says beside its page (`GET /matches`, `GET /teams/{slug}/matches`). */
export interface FilteredList {
  /** The matches that pass the filters, over all the pages. */
  total: number;
  /** The modes of the whole list, whatever the filters. */
  modes: MatchMode[];
  /** The maps of the matches of the mode asked (of all of them without one). */
  maps: string[];
}

export interface MatchList extends FilteredList {
  items: MatchSummary[];
  limit: number;
  offset: number;
}

export interface Round {
  round: number;
  winner_side: "CT" | "T" | null;
  winner_team: "A" | "B" | null;
  reason: string;
  ct_team: "A" | "B";
  score_a: number;
  score_b: number;
  is_overtime: boolean;
  bomb_site: string | null;
  bomb_planted: boolean;
}

export interface Player {
  steam_id: string;
  name: string;
  team: "A" | "B";
  rank: number | null;
  rounds_on_team: number;
  line: PlayerLine;
}

export interface MatchDetail extends MatchSummary {
  team_a_name: string | null;
  team_b_name: string | null;
  tickrate: number | null;
  unavailable: string[];
  error: string | null;
  rounds: Round[];
  players: Player[];
}

/** A player of a team's match who is a member of the team now, or was on its roster on the
 * match's date (`docs/contrat-api-equipes-e3.md` in the HQ). */
export interface TeamPlayerRef {
  steam_id: string;
  /** The name in that match. */
  name: string;
  team: "A" | "B";
}

/** A match the team sees, read from the team's side (`GET /teams/{slug}/matches`). */
export interface TeamMatchSummary {
  id: string;
  played_at: string | null;
  ended_at: string | null;
  mode: string;
  status: MatchStatus;
  map: string | null;
  score_a: number | null;
  score_b: number | null;
  rounds_played: number | null;
  /** Why the team sees it: `roster`, `shared`, and `team` for its own uploads (any other is
   * shown as a team match). */
  reason: string;
  /** The side 3 or more of the team's roster played on; `null` when none did (a shared solo
   * match) or both did. */
  our_team: "A" | "B" | null;
  our_result: Result | null;
  team_players: TeamPlayerRef[];
}

export interface TeamMatchList extends FilteredList {
  items: TeamMatchSummary[];
  limit: number;
  offset: number;
}

export interface TeamMatchPlayer extends Player {
  /** A member of the team now, or on its roster on the match's date. */
  member: boolean;
}

export interface TeamMatchDetail extends TeamMatchSummary {
  team_a_name: string | null;
  team_b_name: string | null;
  tickrate: number | null;
  unavailable: string[];
  error: string | null;
  rounds: Round[];
  players: TeamMatchPlayer[];
}

/** A comment of a team's review on a round (`docs/contrat-api-equipes-e7.md` in the HQ). Plain
 * text, shown as such: never as HTML. */
export interface ReviewComment {
  id: string;
  match_id: string;
  round: number;
  /** The instant of the round it is about, in the demo's ticks. */
  tick: number | null;
  body: string;
  /** The name it is signed with; `null` once its author's account is erased ("former member"). */
  author_name: string | null;
  mine: boolean;
  can_edit: boolean;
  can_delete: boolean;
  created_at: string;
  edited_at: string | null;
}

/** A tag of the team's review, with how many rounds carry it (`GET …/review/tags`). */
export interface TeamTag {
  label: string;
  rounds: number;
}

export interface RoundTags {
  round: number;
  tags: string[];
}

export interface ReviewPermissions {
  comment: boolean;
  manage: boolean;
}

/** A team's review of one match (`GET /teams/{slug}/matches/{id}/review`). */
export interface MatchReview {
  comments: ReviewComment[];
  tags: RoundTags[];
  /** Every playlist of the team, with the rounds of this match already in it. */
  playlists: { id: string; name: string; rounds: number[] }[];
  permissions: ReviewPermissions;
}

export interface PlaylistSummary {
  id: string;
  name: string;
  description: string;
  /** Its rounds of matches the team sees. */
  rounds: number;
  created_at: string;
  updated_at: string;
}

export interface PlaylistRound {
  match_id: string;
  round: number;
  map: string | null;
  played_at: string | null;
  mode: string;
  score_a: number | null;
  score_b: number | null;
  our_team: "A" | "B" | null;
  winner_team: "A" | "B" | null;
  tags: string[];
  comments: number;
}

export interface Playlist extends PlaylistSummary {
  /** In the playlist's order: the rounds of matches the team sees. */
  items: PlaylistRound[];
  permissions: ReviewPermissions;
}

/** A team's home (`GET /teams/{slug}/overview`). */
export interface TeamOverview {
  /** Every match the team sees. */
  matches: number;
  recent: TeamMatchSummary[];
  /** The parsed matches of the last `days` days whose side is known. */
  record: { days: number; wins: number; losses: number; ties: number };
}

/** Which of a team's matches its stats read: `official` is every mode but scrims. */
export type TeamMatchType = "all" | "scrim" | "official";
export type BuyType = "pistol" | "eco" | "semi" | "force" | "full";

/** Rounds and the rounds won, added up over matches: the rate is `won / rounds`. */
export interface RoundCount {
  rounds: number;
  won: number;
}

/** A team's T rounds on one map, by the site of the plant (`none`: no plant; `unknown`: a plant
 * on no named site). */
export interface TeamSiteRow extends RoundCount {
  map: string;
  site: "A" | "B" | "none" | "unknown";
}

/** Rounds with a plant by the players alive on each side at the plant (`us` v `them`). */
export interface TeamSituationRow extends RoundCount {
  us: number;
  them: number;
}

export interface TeamPlantBlock extends RoundCount {
  /** A then B; a plant on no named site counts in the total only. */
  by_site: (RoundCount & { site: "A" | "B" })[];
  /** Largest advantage first. */
  by_situation: TeamSituationRow[];
}

/** One of the team's players in its trade network: their deaths, and those traded. */
export interface TeamTradePlayer {
  steam_id: string;
  name: string;
  deaths: number;
  traded: number;
}

/** `trader` traded `victim`'s death `count` times (a player may trade their own death). */
export interface TeamTradeLink {
  trader: string;
  victim: string;
  count: number;
}

/** T rounds of one kind of take, and those with smokes among them. */
export interface TakeCount extends RoundCount {
  /** Rounds with T smokes in the site's lane around the take (0 without a take). */
  smokes: number;
  smokes_won: number;
  /** 95 % interval of (this rate − the rate of the map's other T rounds), 0 to 1; null when
   * either side has fewer than 20 rounds. Colour only when it excludes zero. */
  gap: [number, number] | null;
}

/** A team's T rounds on one site (`none`: no take), then before and after 0:40. */
export interface TakeSite {
  site: "A" | "B" | "none";
  all: TakeCount;
  /** Null for `none`. */
  early: TakeCount | null;
  late: TakeCount | null;
}

/** A team's T takes on one map that has zones (E10a contract in the HQ). */
export interface TakeMap extends RoundCount {
  map: string;
  /** A, B, none; a site without a round is left out. */
  sites: TakeSite[];
}

/** The team's rounds with one buy. */
export interface BuyRow extends RoundCount {
  buy: BuyType;
  /** The same rounds by the enemy's buy, the five types in order; absent from an older API. */
  against?: (RoundCount & { buy: BuyType })[];
}

/** A team's tactical numbers (`GET /teams/{slug}/stats`, E6 contract in the HQ). */
export interface TeamStats {
  map: string | null;
  days: number;
  type: TeamMatchType;
  /** The maps of the period and type, for the map filter. */
  maps: string[];
  matches: number;
  rounds: number;
  /** Matches that would count but whose team metrics are not written yet: left out. */
  pending: number;
  trade_window_s: number | null;
  metrics: { id: string; version: string }[];
  sites: TeamSiteRow[];
  post_plant: TeamPlantBlock;
  retakes: TeamPlantBlock;
  /** The five buy types, in this order. */
  economy: BuyRow[];
  /** The team's players only: anyone else on our side is neither named nor counted. */
  trades: { players: TeamTradePlayer[]; links: TeamTradeLink[] };
  /** One entry per map of the selection with zones; absent from an older API. */
  takes?: TakeMap[];
  /** Maps of the selection without zones, sorted; absent from an older API. */
  takes_unavailable?: string[];
}

/** A kind of round of a team, which its round list can show by itself. */
export interface TeamSituation extends RoundCount {
  kind: "side" | "post_plant" | "retake" | "pistol" | "full_buys";
  /** Null for pistols and full buys, which are of every map of the selection. */
  map: string | null;
  side: "CT" | "T" | null;
  site: "A" | "B" | null;
  matches: number;
}

/** A situation whose share of rounds won stands clear of what it is compared with: the team's
 * other rounds of the same kind, or 50 % (`even`). */
export interface TeamFinding extends TeamSituation {
  against: "same_kind" | "even";
  /** 0 for `even`. */
  others_rounds: number;
  others_won: number;
  /** The interval of the gap, -1 to 1, widened for the number of situations compared. */
  gap: [number, number];
}

/** What stands out in a team's rounds (`GET /teams/{slug}/findings`, `docs/team-findings.md`). */
export interface TeamFindings {
  map: string | null;
  days: number;
  type: TeamMatchType;
  matches: number;
  rounds: number;
  /** Matches that would count but whose team metrics are not written yet. */
  pending: number;
  /** The situations with enough rounds to be compared. */
  compared: number;
  /** What weighs most first. */
  work: TeamFinding[];
  strengths: TeamFinding[];
  /** The situation nearest to being compared, when none can be. */
  closest: (TeamSituation & { others_rounds: number | null }) | null;
  min_rounds: number;
  min_matches: number;
  /** What a gap between maps or sites must exceed, 0 to 1. */
  margin: number;
}

/** What a team's round list keeps (`lib/team-rounds.ts` reads it from the address); `null` keeps
 * everything. */
export interface RoundFilters {
  map: string | null;
  days: number;
  type: TeamMatchType;
  side: "CT" | "T" | null;
  buy: BuyType | null;
  enemyBuy: BuyType | null;
  plant: "any" | "A" | "B" | "unknown" | "none" | null;
  /** Players alive at the plant, ours first: `3v2`. */
  situation: string | null;
  opening: "won" | "lost" | null;
  result: "won" | "lost" | null;
  tag: string | null;
}

/** One round of a team's match, from its side (`docs/contrat-api-rounds.md` in the HQ). */
export interface TeamRound {
  match_id: string;
  round: number;
  map: string | null;
  played_at: string;
  mode: string;
  match_score_us: number | null;
  match_score_them: number | null;
  /** The score as the round starts. */
  score_us: number;
  score_them: number;
  side: "CT" | "T";
  won: boolean;
  reason: string;
  buy: BuyType;
  enemy_buy: BuyType;
  plant: "A" | "B" | "unknown" | "none";
  /** Players alive at the plant; `null` without a plant. */
  us: number | null;
  them: number | null;
  /** Whose first kill. */
  opening: "won" | "lost" | null;
  tags: string[];
  comments: number;
}

export interface TeamRoundList {
  items: TeamRound[];
  limit: number;
  offset: number;
  /** The rounds the filters keep, on every page, those won and their matches. */
  total: number;
  won: number;
  matches: number;
  pending: number;
  maps: string[];
  permissions: ReviewPermissions;
}

/** One metric of one player in one match, on the whole match (`match`) or on one side. */
export interface MetricValue {
  metric_id: string;
  version: string;
  name: string;
  unit: string;
  better: Comparison["better"];
  scope: "match" | "ct" | "t";
  value: number | null;
}

export interface PlayerMetrics {
  match_id: string;
  steam_id: string;
  metrics: MetricValue[];
}

/** Why a demo sent now would be refused, before sending it (`GET /uploads`). */
export type UploadRefusal =
  | "off"
  | "disk_full"
  | "consent"
  | "quota"
  | "busy"
  /** A team's only: the member's role may not send (`matches.upload`). */
  | "forbidden"
  /** A team's only: fewer than 3 consenting registered players were ever on its roster. */
  | "not_enough_roster"
  /** A team's only: 3 were, but fewer than 3 of them accepted the team's agreement. */
  | "roster_not_agreed";

/** A demo the player sent, and what became of it. */
export interface UploadLine {
  upload_id: string;
  /** The match it became, or the one it already was (a demo sent twice): open it once ready. */
  match_id: string;
  received_at: string;
  mode: string;
  map: string | null;
  played_at: string | null;
  /** `fetching`: the server is downloading it from FACEIT (a link the extension sent). */
  state: "fetching" | "processing" | "ready" | "refused" | "failed";
  /** Why it was refused or failed: `expired`, `download_failed` (FACEIT links), `not_a_demo`, `corrupt`, `too_large`, `unsupported_mode`,
   * `not_a_player`, `parse_failed`; for a team's, `not_enough_roster` or
   * `roster_not_agreed` instead of `not_a_player`. */
  reason: string | null;
  /** Who sent a team's upload, read in a team's history only: null there when the sender does
   * not consent to the analysis, or has no account; always null in the player's own list. */
  sent_by?: string | null;
}

export interface UploadList {
  items: UploadLine[];
  refusal: UploadRefusal | null;
  /** How many demos may still be sent today; `null` without a daily limit, and for a member who may
   * not send for the team. Missing from an API that predates it. */
  left?: number | null;
  /** The instance checks FACEIT matches with FACEIT: one that agrees counts for every registered
   * player of it. */
  faceit_checked?: boolean;
  /** The largest file the API takes. */
  max_bytes: number;
}

/** The FACEIT extension on this account: whether the instance takes its links, and its token. */
export interface ExtensionState {
  enabled: boolean;
  linked_at: string | null;
  last_used_at: string | null;
  /** A mark of the link, which the page hands to the extension: it starts an import only if it holds
   * the same one. Null when not linked; absent from an API that predates it. */
  link_mark?: string | null;
  install: { firefox: string | null; chrome: string | null };
}

/** The player's FACEIT matches not imported yet, newest first. */
export interface FaceitMatches {
  /** No API key here; no FACEIT account for this Steam account; FACEIT does not answer. */
  faceit: "ok" | "off" | "not_found" | "unavailable";
  /** Why a link sent now would be refused. */
  refusal: UploadRefusal | null;
  items: {
    faceit_id: string;
    url: string;
    finished_at: string;
    map: string | null;
    /** A best-of-three partly here: the numbers of the maps left to import. */
    maps_left?: number[] | null;
  }[];
}

/** The cookie header to forward: only our session cookie. */
async function sessionHeader(): Promise<Record<string, string>> {
  const session = (await cookies()).get(SESSION_COOKIE);
  return session ? { cookie: `${SESSION_COOKIE}=${session.value}` } : {};
}

export class ApiError extends Error {}

/** Before each new try of a read that got no answer. */
const RETRY_MS = [100, 400];
/** Past this, an API that does not answer is not asked again: the player waits for a page. */
const PATIENCE_MS = 3000;

/**
 * A GET to the API, asked again when no answer came at all: a connection refused, or closed as we
 * reused it (the API drops an idle one after a few seconds, or restarts). One such miss is no reason
 * to tell a player that their sessions could not be loaded. An answer is never asked again, even an
 * error: the API spoke. For reads only: a write may have gone through.
 */
async function read(path: string): Promise<Response> {
  const url = `${internalApiUrl()}${path}`;
  const options = { headers: await sessionHeader(), cache: "no-store" } as const;
  const started = Date.now();
  try {
    return await fetch(url, options);
  } catch (error) {
    let last = error;
    for (const wait of RETRY_MS) {
      // `fetch` throws a `TypeError` for the network, and nothing else is one of its failures.
      if (!(last instanceof TypeError) || Date.now() - started > PATIENCE_MS) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
      try {
        // With a signal of its own: without one, Next.js takes it for the same request and gives
        // back the first failure (`dedupe-fetch`).
        return await fetch(url, { ...options, signal: new AbortController().signal });
      } catch (again) {
        last = again;
      }
    }
    throw last;
  }
}

/**
 * GET from the API. `null` when not signed in; `notFound()` on 404, and on an address the API
 * cannot read (`refusedAddress`); on a team that waits for the player's agreement, leads to it
 * (`agreementAsked`). Called once per path within
 * one request: the layout, the page and its metadata all ask for `/me`, the page and its metadata
 * for the match (React `cache`, which lives as long as the request: nothing is kept for another
 * user).
 */
export const apiGet = cache(async function apiGet<T>(path: string): Promise<T | null> {
  const response = await read(path);
  if (response.status === 401) return null;
  if (response.status === 404) notFound();
  if (response.status === 422 && refusedAddress(422, await response.json().catch(() => null))) {
    notFound();
  }
  if (response.status === 403) {
    const agreement = agreementAsked(path, 403, await response.json().catch(() => null));
    if (agreement) redirect(agreement);
  }
  if (!response.ok) throw new ApiError(`API ${path}: HTTP ${response.status}`);
  return (await response.json()) as T;
});

/** What the API said for a part of a page: its data, or none, and then whether that is a failure
 * (a server error, no answer) or an answer (there is none, or not for this player). */
export interface Asked<T> {
  data: T | null;
  failed: boolean;
}

/**
 * GET from the API for a part of a page, which stands without it: never throws. A page that would
 * say "there is none" reads `failed` first. Called once per path within one request, as `apiGet`.
 */
const apiAsk = cache(async function apiAsk<T>(path: string): Promise<Asked<T>> {
  try {
    const response = await read(path);
    if (response.ok) return { data: (await response.json()) as T, failed: false };
    return { data: null, failed: response.status >= 500 || response.status === 429 };
  } catch {
    return { data: null, failed: true };
  }
});

/** The same without the reason: `null` on any failure (not signed in, missing, server error, no
 * answer), for data whose absence says nothing, such as the matches behind a priority's evidence. */
export async function apiGetOptional<T>(path: string): Promise<T | null> {
  return (await apiAsk<T>(path)).data;
}

/** What a write answered: its status, and the `detail` of an error (e.g. `{ field }` on 422). */
export interface ApiResult {
  ok: boolean;
  status: number;
  detail: unknown;
  /** The body of a success, parsed (`null` when there is none or it is not JSON). */
  data?: unknown;
}

/** Sends a write to the API with the session cookie, and says how it went. A server that does
 * not answer reads as a 503, after `timeoutMs` when the caller cannot wait for it. */
export async function apiSend(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
  timeoutMs?: number,
): Promise<ApiResult> {
  const headers: Record<string, string> = await sessionHeader();
  if (body !== undefined) headers["content-type"] = "application/json";
  try {
    const response = await fetch(`${internalApiUrl()}${path}`, {
      method,
      headers,
      body: body === undefined ? null : JSON.stringify(body),
      cache: "no-store",
      ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (response.ok) return { ok: true, status: response.status, detail: null, data: parsed };
    const detail = (parsed as { detail?: unknown } | null)?.detail ?? null;
    return { ok: false, status: response.status, detail };
  } catch {
    return { ok: false, status: 503, detail: null };
  }
}

/** The field a 422 names (`{ detail: { field } }`), if any. */
export function refusedField(result: ApiResult): string | null {
  const detail = result.detail as { field?: unknown } | null;
  return result.status === 422 && typeof detail?.field === "string" ? detail.field : null;
}

/** The stable code a refusal carries (`slug_taken`, `forbidden`…): its `detail` as a string, or
 * its `reason` as `uploads.py` sends it. `null` when there is none. */
export function refusalCode(result: ApiResult): string | null {
  const { detail } = result;
  if (typeof detail === "string") return /^[a-z_]+$/.test(detail) ? detail : null;
  const reason = (detail as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" ? reason : null;
}

/** POST to the API with the session cookie, and a JSON body if given. */
export async function apiPost(path: string, body?: unknown): Promise<void> {
  const headers: Record<string, string> = await sessionHeader();
  if (body !== undefined) headers["content-type"] = "application/json";
  await fetch(`${internalApiUrl()}${path}`, {
    method: "POST",
    headers,
    body: body === undefined ? null : JSON.stringify(body),
    cache: "no-store",
  });
}

export interface Comparison {
  metric_id: string;
  version: string;
  name: string;
  unit: string;
  /** Which way is an improvement. */
  better: "higher" | "lower" | "neutral";
  /** `value`, or `per_round` for totals compared per round played. */
  basis: "value" | "per_round";
  session: number | null;
  reference: number | null;
  /** The 10th and 90th percentile of the reference's values, in the unit and on the basis of
   * `reference` (its median). Absent or `null` when the reference is too thin, or while the API
   * predates them: the metric then keeps its gap bar. */
  reference_p10?: number | null;
  reference_p90?: number | null;
  delta: number | null;
  /** What a rate or an average stands on in this session: the rounds played, or its cases (the
   * opening duels for the opening success). `null` for totals, or when a count it rests on is
   * missing. */
  cases: number | null;
  /** The value can be negative (K-D): a gap in % of the reference means nothing for it. */
  signed: boolean;
}

export interface SessionSummary {
  id: string;
  started_at: string;
  ended_at: string;
  matches: number;
  rounds: number;
  wins: number;
  losses: number;
  ties: number;
  enough: boolean;
  headlines: Comparison[];
  /** Its matches, in the order played. */
  maps: PlayedMap[];
  /** The modes of its matches (`premier`, `faceit`...), the most played first. Absent from an API
   * that predates them. */
  modes?: string[];
  /** Its first priority; `null` when no rule fired. */
  top_priority: TopPriority | null;
}

/** A match of a session, as the list of sessions shows it. */
export interface PlayedMap {
  match_id: string;
  map: string | null;
  /** For the player; `null` when the score is unknown. */
  result: Result | null;
  my_score: number | null;
  their_score: number | null;
}

/** A session's first priority, as the list of sessions shows it (the report has them all). */
export interface TopPriority {
  rule_id: string;
  message_key: string;
  args: Record<string, unknown>;
  cost: number;
  rounds_touched: number;
  rounds_lost: number;
}

export interface SessionList {
  items: SessionSummary[];
  limit: number;
  offset: number;
}

export interface AdviceEvent {
  match_id: string;
  round: number;
  tick: number;
  /** A few seconds before the event: `demo_gototick` lands just before it. */
  goto_tick: number;
  map?: string;
  side?: string;
  zone?: string;
  /** Of a death nobody traded, in the game's units. */
  nearest_teammate_distance?: number | null;
  [detail: string]: unknown;
}

export interface Advice {
  id: string;
  rule_id: string;
  rule_version: string;
  priority: number;
  message_key: string;
  args: {
    metric: string;
    unit: string;
    basis: Comparison["basis"] | "pattern";
    session: number | null;
    reference: number | null;
    events: number;
    rounds_touched: number;
    rounds_lost: number;
    actions: string[];
    indicator: string;
    map?: string;
    side?: string;
    zone?: string;
    history_events?: number;
    /** A clear signal: very unlikely to come from chance. */
    strong?: boolean;
  };
  evidence: AdviceEvent[];
  cost: number;
  my_vote: 1 | -1 | null;
}

export interface FollowUp {
  rule_id: string;
  indicator: string;
  name: string;
  unit: string;
  basis: Comparison["basis"];
  better: Comparison["better"];
  /** The indicator in the session that raised the priority. */
  then: number | null;
  now: number | null;
  reference: number | null;
  /** Oldest first, this session last. */
  history: { session_id: string; started_at: string; value: number | null }[];
}

export interface SessionReport extends SessionSummary {
  /** Up to three priorities. */
  advice: Advice[];
  /** Every other rule that fired, most costly first. */
  other_findings: Advice[];
  follow_up: FollowUp[];
  reference: {
    /** `self`, `level` (players of the same level in the session's mode) or `none`. */
    kind: "self" | "level" | "none";
    /** The modes of the reference's matches: the session's own when they are enough, several when
     * it mixes them. Empty when not known (a report computed before they were noted); absent from
     * an API that predates them. */
    modes?: string[];
    level_low: number | null;
    level_high: number | null;
    since: string;
    until: string;
    matches: number;
    rounds: number;
    enough: boolean;
    min_matches: number;
    min_rounds: number;
    /** No reference yet, but one by FACEIT level may come within minutes: FACEIT is confirming the
     * session's match. Absent from an API that predates it. */
    level_pending?: boolean;
  };
  match_list: MatchSummary[];
  metrics: Comparison[];
  /** The player's costliest habit now (`GET /me/habits`, their stored reference), recalled under
   * the priorities; null without one. Absent from an API that predates the habits. */
  top_habit?: Habit | null;
}

/** A habit's family, as the habits page groups them. */
export type HabitFamily = "duels" | "economy" | "positions";

/** What a player always does over the window, against a level or (positions) on their own. */
export interface Habit {
  /** The metric, or for a death spot `pos.recurring_death_spot:<map>:<side>:<zone>`. */
  id: string;
  family: HabitFamily;
  /** What the site keys its texts on. */
  metric_id: string;
  version: string | null;
  /** The player's mean over the window (a share 0-1 for `share`); for a death spot, the zone's
   * share of the side's untraded deaths. */
  value: number;
  /** The band's median, in the same unit; null for a position. */
  median: number | null;
  unit: "share" | "per_round" | "count" | "seconds" | "units" | "dollars";
  /** Among the band's players, 0-100, low on the bad side; null for a position or when the band
   * cannot place players yet. */
  percentile: number | null;
  percentile_reason: "few_repeat_players" | null;
  direction: "low_is_bad" | "high_is_bad";
  cases: number;
  chance: number | null;
  /** The cases it touches: bad cases of a share, cases of a value, deaths in a zone. */
  rounds: number;
  cost: number;
  map: string | null;
  side: string | null;
  zone: string | null;
  /** Up to six rounds that show it, most recent first. */
  evidence: { match_id: string; round: number }[];
}

export interface HabitsReport {
  window_days: number;
  /** The player's matches in the window, every mode. */
  matches: number;
  /** Those compared with the level, in the compared `mode`: Premier served by Valve, or FACEIT
   * checked against FACEIT's own statistics. */
  compared_matches: number;
  min_matches: number;
  /** The mode compared with the level (where the player has the most comparable matches, or the
   * one asked or set); null when none can be. Absent from an API that predates FACEIT: Premier. */
  mode?: HabitMode | null;
  /** This instance can check FACEIT matches and read ELOs (it has a FACEIT key). Absent from an
   * API that predates it: taken as true. */
  faceit_available?: boolean;
  /** Comparable matches of each mode in the window. Absent from an API that predates FACEIT. */
  modes?: Record<HabitMode, number>;
  /** The player's stored setting (the compared `mode` may differ: `auto`, or a mode asked in the
   * address). Absent from an API that predates FACEIT. */
  settings?: HabitSettings;
  band: {
    /** The player's band (2,500 rating points or 250 FACEIT ELO wide, the upper end excluded);
     * null without a rating or ELO, or a band chosen by hand. */
    low: number | null;
    high: number | null;
    /** `premier`: the latest Premier rating; `faceit`: the player's FACEIT ELO; `manual`: chosen
     * in the settings. */
    source: "premier" | "faceit" | "manual" | null;
    /** What `low` and `high` count: a Premier rating or a FACEIT ELO. Absent: a rating. */
    unit?: "rating" | "elo";
    /** The ratings the compared reference pools; null when that band is not published. */
    used_low: number | null;
    used_high: number | null;
    players: number | null;
  };
  reference: HabitReference;
  /** `above` asked, but no band is published above the player's: compared with their own. Absent
   * from an API that predates it. */
  reference_fallback?: boolean;
  /** Costliest first. */
  habits: Habit[];
  not_enough: {
    id: string;
    /** `faceit_unavailable`: the instance cannot check FACEIT matches nor read ELOs (no FACEIT
     * key). */
    reason: "too_few_cases" | "no_band" | "no_reference" | "faceit_unavailable";
  }[];
}

export type HabitReference = "level" | "above";
/** The modes the habits compare with a level in. */
export type HabitMode = "premier" | "faceit";

/** What the player set in the settings (`PUT /me/settings/habits`). */
export interface HabitSettings {
  reference?: HabitReference;
  mode: HabitMode | "auto";
  /** The Premier band chosen by hand (its low end), or null for the player's rating. */
  band: number | null;
  /** The FACEIT ELO band chosen by hand (its low end), or null for the player's ELO. */
  faceit_band: number | null;
}

export const getMe = () => apiGet<Me>("/me");
/** The matches list's page size. The list reads one more, to know whether an older page exists. */
export const MATCH_LIST_PAGE = 30;
/** The sessions list's page size, read the same way. */
export const SESSION_LIST_PAGE = 20;
export const getMatches = (offset: number, filters: MatchFilters) =>
  apiGet<MatchList>(`/matches?${pageQuery(MATCH_LIST_PAGE, offset, filters)}`);
/** The query of a page of `size` matches, plus one, with the list's filters. */
const pageQuery = (size: number, offset: number, filters: MatchFilters) =>
  new URLSearchParams({
    limit: String(size + 1),
    offset: String(offset),
    ...filterParams(filters),
  });
export const getSessions = (offset = 0) =>
  apiGet<SessionList>(`/sessions?limit=${SESSION_LIST_PAGE + 1}&offset=${offset}`);
export const getSession = (id: string) =>
  apiGet<SessionReport>(`/sessions/${encodeURIComponent(id)}`);
/** The player's habits over 30 days, against their level, the one above, or (no `reference`) the
 * one their settings name; in a mode, or (no `mode`) the one their settings name. */
export const getHabits = (reference?: HabitReference, mode?: HabitMode) => {
  const query = new URLSearchParams();
  if (reference) query.set("reference", reference);
  if (mode) query.set("mode", mode);
  const asked = query.toString();
  return apiGet<HabitsReport>(asked ? `/me/habits?${asked}` : "/me/habits");
};
/** The habits, for a page that can do without them (the settings): `null` on any failure. */
export const findHabits = () => apiGetOptional<HabitsReport>("/me/habits");
/** Whether the player's statistics count in the references by level (`opt_out` false), or are
 * left out of them: `null` when the API cannot say. */
export const findReferencesSetting = () =>
  apiGetOptional<{ opt_out: boolean }>("/me/settings/references");
/** The player's notification channels, and what the instance offers: `null` when the API cannot say
 * (or predates them). */
export const findNotifications = () => apiGetOptional<Notifications>("/me/notifications");
export const getMatch = (id: string) => apiGet<MatchDetail>(`/matches/${encodeURIComponent(id)}`);
/** The real players; with `demo`, the demo's invented accounts too (`demo_hidden` counts them
 * when they are left out). */
export const getAdminPlayers = (demo = false) =>
  apiGet<{
    items: AdminPlayer[];
    demo_hidden: number;
    /** Absent from an API that predates open sign-up. */
    signup?: "open" | "invite";
    /** The accounts that hold a place under the cap. */
    accounts?: number;
    /** `UNTRADED_MAX_USERS`; null for no cap. */
    max_users?: number | null;
  }>(demo ? "/admin/players?demo=true" : "/admin/players");
export const getAdminHealth = () => apiGet<Health>("/admin/health");
export const getAdminFunnel = (days: number) => apiGet<Funnel>(`/admin/funnel?days=${days}`);
export const getInvitationRequests = () =>
  apiGet<{ items: InvitationRequest[] }>("/admin/invitation-requests");
/** A match the page can do without: `null` when it is missing or the API fails. */
export const findMatch = (id: string) =>
  apiGetOptional<MatchDetail>(`/matches/${encodeURIComponent(id)}`);
/** A player's metrics in a match, on each scope: `null` when the API cannot give them. */
export const askPlayerMetrics = (matchId: string, steamId: string) =>
  apiAsk<PlayerMetrics>(
    `/matches/${encodeURIComponent(matchId)}/players/${encodeURIComponent(steamId)}`,
  );

/** How many pages of sessions to look through for a match's session (20 per page). */
const SESSION_PAGES = 5;

/**
 * The session a match belongs to, found in the list of sessions (newest first): none when no
 * session holds it, or when the API fails (`failed`). Stops at the first page that reaches back
 * before the match.
 */
export async function askSessionOf(
  matchId: string,
  playedAt: string | null,
): Promise<Asked<SessionSummary>> {
  const none = { data: null, failed: false };
  const played = playedAt ? Date.parse(playedAt) : Number.NaN;
  for (let page = 0; page < SESSION_PAGES; page++) {
    const { data: list, failed } = await apiAsk<SessionList>(
      `/sessions?limit=20&offset=${page * 20}`,
    );
    if (!list) return { data: null, failed };
    const found = list.items.find((s) => s.maps.some((m) => m.match_id === matchId));
    if (found) return { data: found, failed: false };
    const oldest = list.items.at(-1);
    if (list.items.length < list.limit || !oldest || Date.parse(oldest.started_at) < played) {
      return none;
    }
  }
  return none;
}
/** The same without the reason: `null` when no session holds the match, or when the API fails. */
export const findSessionOf = async (matchId: string, playedAt: string | null) =>
  (await askSessionOf(matchId, playedAt)).data;

/** A session's report the page can do without: `null` when it is missing or the API fails. */
export const findSession = (id: string) =>
  apiGetOptional<SessionReport>(`/sessions/${encodeURIComponent(id)}`);
/** The sessions, for a part streamed after the page started: `null` when the API fails. */
export const findSessions = (offset = 0) =>
  apiGetOptional<SessionList>(`/sessions?limit=20&offset=${offset}`);
/** The matches, for a part streamed after the page started: `null` when the API fails. */
export const findMatches = (offset = 0) => apiGetOptional<MatchList>(matchesPath(offset));
const matchesPath = (offset: number) => `/matches?limit=30&offset=${offset}`;
export const getUploads = () => apiGet<UploadList>("/uploads");
/** The player's uploads, for a page that can do without: `null` when the API fails. */
export const findUploads = () => apiGetOptional<UploadList>("/uploads");
/** The FACEIT extension, `null` when the API predates it: the pages then do without. */
export const findExtension = () => apiGetOptional<ExtensionState>("/extension");
/** A team's uploads, for a member who reads its matches: the 404 page for anyone else. */
export const getTeamUploads = (slug: string) =>
  apiGet<UploadList>(`/teams/${encodeURIComponent(slug)}/uploads`);

/** A team the player belongs to: the 404 page otherwise (the API answers alike for a team that
 * does not exist and one they are not in). */
export const getTeam = (slug: string) => apiGet<Team>(`/teams/${encodeURIComponent(slug)}`);
/** A team the page can do without: `null` when it is missing or the API fails. */
export const findTeam = (slug: string) =>
  apiGetOptional<Team>(`/teams/${encodeURIComponent(slug)}`);
/** A team's active invitations, for those who manage its members: `null` otherwise. */
export const findTeamInvitations = (slug: string) =>
  apiGetOptional<TeamInvitation[]>(`/teams/${encodeURIComponent(slug)}/invitations`);
/** Creates a role in a team (`roles.manage`; `docs/contrat-api-roles.md` in the HQ). A refusal
 * carries one of the codes `roleError` reads (`lib/team-roles`). */
export const createTeamRole = (slug: string, role: { name: string; permissions: string[] }) =>
  apiSend(`/teams/${encodeURIComponent(slug)}/roles`, "POST", role);
/** Renames a team's role, changes its permissions, or both. */
export const updateTeamRole = (
  slug: string,
  roleId: string,
  change: { name?: string; permissions?: string[] },
) =>
  apiSend(
    `/teams/${encodeURIComponent(slug)}/roles/${encodeURIComponent(roleId)}`,
    "PATCH",
    change,
  );
/** Deletes a team's role: refused while a member or an invitation link holds it. */
export const deleteTeamRole = (slug: string, roleId: string) =>
  apiSend(`/teams/${encodeURIComponent(slug)}/roles/${encodeURIComponent(roleId)}`, "DELETE");
/** The team's Discord channel, for a member who reads its matches: `null` when the API does not
 * say (an older API, a role that may not read it, no answer). */
export const findTeamDiscord = async (slug: string): Promise<TeamDiscord | null> =>
  readTeamDiscord(await apiGetOptional<unknown>(`/teams/${encodeURIComponent(slug)}/discord`));
/** Links a channel (`webhook_url`, the first time or to replace it) or changes its settings. */
export const saveTeamDiscord = (
  slug: string,
  link: { webhook_url?: string; mode: DiscordMode; locale: DiscordLocale },
) => apiSend(`/teams/${encodeURIComponent(slug)}/discord`, "PUT", link);
export const testTeamDiscord = (slug: string) =>
  apiSend(`/teams/${encodeURIComponent(slug)}/discord/test`, "POST");
export const removeTeamDiscord = (slug: string) =>
  apiSend(`/teams/${encodeURIComponent(slug)}/discord`, "DELETE");
export const getAdminTeams = () => apiGet<AdminTeam[]>("/admin/teams");
/** A clip a stratbook element carries, as the element gives it (`docs/contrat-api-stratbook.md`
 * in the HQ). */
export interface ElementClip {
  id: string;
  status: "pending" | "ready" | "rejected";
  duration_ms: number | null;
  has_thumbnail: boolean;
}

/** What a lineup's write sends: the whole element (a write replaces it). */
export interface LineupInput {
  map: string;
  side: "T" | "CT";
  site: "A" | "B" | "mid";
  grenade: "smoke" | "flash" | "molotov" | "he";
  throw: "stand" | "jump" | "run" | "walk" | "runjump";
  title: string;
  from_text: string;
  aim_text: string;
  /** A `setpos …; setang …` command; the site reads it again before copying it (`cleanSetpos`). */
  setpos: string | null;
  clip_id: string | null;
  /** An `https://` address; the site reads it again before linking it (`cleanVideoUrl`). */
  video_url: string | null;
}

export interface Lineup extends LineupInput {
  id: string;
  clip: ElementClip | null;
  /** The author's name when they wrote it; `null` once their account is erased. */
  author_name: string | null;
  created_at: string;
  updated_at: string;
}

/** What a map of the stratbook holds. */
export interface StratbookMap {
  map: string;
  lineups: number;
  strats: number;
  execs: number;
}

export interface Stratbook {
  /** Whether the member's role writes the stratbook (`stratbook.edit`). */
  can_edit: boolean;
  maps: StratbookMap[];
  /** The players a strat's or an exec's task may be given to. */
  roster: { user_id: string; name: string }[];
}

/** A team's clips (`docs/contrat-api-clips.md` in the HQ): what the stratbook reads of them. */
export interface ClipList {
  items: { id: string; state: "pending" | "ready" | "rejected"; reason: string | null }[];
  max_clip_bytes: number;
  max_seconds: number;
  can_edit: boolean;
  /** Why a clip sent now would be refused (`off` when this instance stores none). */
  refusal: string | null;
}

/** A team's stratbook, for a member who reads its matches: the 404 page for anyone else. */
export const getStratbook = (slug: string) =>
  apiGet<Stratbook>(`/teams/${encodeURIComponent(slug)}/stratbook`);
/** The lineups of a map, latest first. */
export const getLineups = (slug: string, map: string) =>
  apiGet<Lineup[]>(
    `/teams/${encodeURIComponent(slug)}/stratbook/lineups?map=${encodeURIComponent(map)}`,
  );
/** The same, for a write that needs the lineup as it is kept: `null` on any failure. */
export const findLineups = (slug: string, map: string) =>
  apiGetOptional<Lineup[]>(
    `/teams/${encodeURIComponent(slug)}/stratbook/lineups?map=${encodeURIComponent(map)}`,
  );
/** Writes a lineup (`stratbook.edit`): a new one, or the whole of an existing one. A refusal
 * carries one of the codes `lineupError` reads (`lib/stratbook`). */
export const createLineup = (slug: string, lineup: LineupInput) =>
  apiSend(`/teams/${encodeURIComponent(slug)}/stratbook/lineups`, "POST", lineup);
export const updateLineup = (slug: string, id: string, lineup: LineupInput) =>
  apiSend(
    `/teams/${encodeURIComponent(slug)}/stratbook/lineups/${encodeURIComponent(id)}`,
    "PUT",
    lineup,
  );
/** Deletes a lineup, and the clip it carries. */
export const deleteLineup = (slug: string, id: string) =>
  apiSend(
    `/teams/${encodeURIComponent(slug)}/stratbook/lineups/${encodeURIComponent(id)}`,
    "DELETE",
  );
/** A team's clips, which the stratbook stands without: `null` when the API cannot give them
 * (sending a clip is then closed, the rest works). */
export const findTeamClips = (slug: string) =>
  apiGetOptional<ClipList>(`/teams/${encodeURIComponent(slug)}/clips`);
/** Deletes a clip nothing carries (one sent for a lineup that could not take it). */
export const deleteTeamClip = (slug: string, id: string) =>
  apiSend(`/teams/${encodeURIComponent(slug)}/clips/${encodeURIComponent(id)}`, "DELETE");

/** Who a strat's step or an exec's task is for: a role in the game, a player of the roster (under
 * the name they had when it was written), or the whole team (`null`). */
export type Who =
  | { kind: "role"; role: string }
  | { kind: "player"; user_id: string; name: string }
  | null;
/** The same as a write sends it: the API gives the player's name itself. */
export type WhoInput = { kind: "role"; role: string } | { kind: "player"; user_id: string } | null;

/** What a strat's write sends: the whole element, its steps in order. */
export interface StratInput {
  map: string;
  side: "T" | "CT";
  kind: "default" | "pistol" | "eco" | "antieco" | "force" | "retake";
  title: string;
  steps: { who: WhoInput; text: string }[];
  notes: string;
  tags: string[];
  clip_id: string | null;
  video_url: string | null;
}

export interface Strat extends Omit<StratInput, "steps"> {
  id: string;
  steps: { who: Who; text: string }[];
  clip: ElementClip | null;
  author_name: string | null;
  created_at: string;
  updated_at: string;
}

/** What an exec's write sends: the whole element, its tasks and steps in order. */
export interface ExecInput {
  map: string;
  side: "T" | "CT";
  site: "A" | "B" | "mid";
  title: string;
  timing: string;
  /** `lineup_id`: a lineup of the team on the exec's map, or none. */
  tasks: { who: WhoInput; text: string; lineup_id: string | null }[];
  steps: string[];
  notes: string;
  clip_id: string | null;
  video_url: string | null;
}

export interface Exec extends Omit<ExecInput, "tasks"> {
  id: string;
  tasks: { who: Who; text: string; lineup_id: string | null }[];
  clip: ElementClip | null;
  author_name: string | null;
  created_at: string;
  updated_at: string;
}

const plansPath = (slug: string, type: "strat" | "exec", map?: string, id?: string) =>
  `/teams/${encodeURIComponent(slug)}/stratbook/${type}s${id ? `/${encodeURIComponent(id)}` : ""}${
    map ? `?map=${encodeURIComponent(map)}` : ""
  }`;
/** The strats and the execs of a map, latest first. */
export const getStrats = (slug: string, map: string) =>
  apiGet<Strat[]>(plansPath(slug, "strat", map));
export const getExecs = (slug: string, map: string) => apiGet<Exec[]>(plansPath(slug, "exec", map));
/** The same, for a write that needs the element as it is kept: `null` on any failure. */
export const findStrats = (slug: string, map: string) =>
  apiGetOptional<Strat[]>(plansPath(slug, "strat", map));
export const findExecs = (slug: string, map: string) =>
  apiGetOptional<Exec[]>(plansPath(slug, "exec", map));
/** Writes a strat or an exec (`stratbook.edit`): a new one (no `id`), or the whole of an existing
 * one. A refusal carries one of the codes `planError` reads (`lib/stratbook-plans`). */
export const saveStratbookPlan = (
  slug: string,
  type: "strat" | "exec",
  id: string | null,
  plan: StratInput | ExecInput,
) => apiSend(plansPath(slug, type, undefined, id ?? undefined), id ? "PUT" : "POST", plan);
/** Deletes a strat or an exec, and the clip it carries. */
export const deleteStratbookPlan = (slug: string, type: "strat" | "exec", id: string) =>
  apiSend(plansPath(slug, type, undefined, id), "DELETE");
/** A team's tags on its rounds, most used first, for the tag field's suggestions: `null` when the
 * API cannot give them (the field works without). */
export const findTeamTags = (slug: string) =>
  apiGetOptional<TeamTag[]>(`/teams/${encodeURIComponent(slug)}/review/tags`);
/** Matches on a team's pages, read in pages of `TEAM_MATCH_PAGE` (plus one, to know whether an
 * older page exists). */
export const TEAM_MATCH_PAGE = 20;
export const getTeamMatches = (slug: string, offset: number, filters: MatchFilters) =>
  apiGet<TeamMatchList>(
    `/teams/${encodeURIComponent(slug)}/matches?${pageQuery(TEAM_MATCH_PAGE, offset, filters)}`,
  );
export const getTeamMatch = (slug: string, id: string) =>
  apiGet<TeamMatchDetail>(`/teams/${encodeURIComponent(slug)}/matches/${encodeURIComponent(id)}`);
/** A team's tactical numbers over its matches, filters as the API takes them. */
export const getTeamStats = (
  slug: string,
  filters: { map: string | null; days: number; type: TeamMatchType },
) => {
  const query = new URLSearchParams({ days: String(filters.days), type: filters.type });
  if (filters.map) query.set("map", filters.map);
  return apiGet<TeamStats>(`/teams/${encodeURIComponent(slug)}/stats?${query}`);
};
/** What stands out in a team's rounds, which its pages stand without: `null` on any failure, an API
 * that predates it included. */
export const askTeamFindings = (
  slug: string,
  filters: { map: string | null; days: number; type: TeamMatchType },
) => {
  const query = new URLSearchParams({ days: String(filters.days), type: filters.type });
  if (filters.map) query.set("map", filters.map);
  return apiAsk<TeamFindings>(`/teams/${encodeURIComponent(slug)}/findings?${query}`);
};
/** A team's rounds over its matches, read in pages of `TEAM_ROUND_PAGE`. */
export const TEAM_ROUND_PAGE = 50;
export async function getTeamRounds(
  slug: string,
  filters: RoundFilters,
  offset = 0,
  limit = TEAM_ROUND_PAGE,
): Promise<TeamRoundList | null> {
  const query = apiFilters(filters);
  query.set("limit", String(limit));
  query.set("offset", String(offset));
  const [list, texts] = await Promise.all([
    apiGet<TeamRoundList>(`/teams/${encodeURIComponent(slug)}/rounds?${query}`),
    reviewTexts(slug),
  ]);
  return list && translateRounds(list, texts);
}
/** A team's tags to filter rounds by: the label the API knows, and the one the page shows (the
 * demo's review reads in the page's language). Empty when the API cannot give them. */
export async function findTagChoices(slug: string): Promise<{ value: string; label: string }[]> {
  const [tags, texts] = await Promise.all([findTeamTags(slug), reviewTexts(slug)]);
  return (tags ?? []).map(({ label }) => ({ value: label, label: shownText(label, texts) }));
}
/** A team's home figures, which the page can do without: `null` on any failure (a role without
 * `matches.read` included). */
export const askTeamOverview = (slug: string) =>
  apiAsk<TeamOverview>(`/teams/${encodeURIComponent(slug)}/overview`);

/** A team's review of one of its matches, which the match page stands without: `null` on any
 * failure. */
export async function findMatchReview(slug: string, id: string): Promise<MatchReview | null> {
  const [review, texts] = await Promise.all([
    apiGetOptional<MatchReview>(
      `/teams/${encodeURIComponent(slug)}/matches/${encodeURIComponent(id)}/review`,
    ),
    reviewTexts(slug),
  ]);
  return review && translateReview(review, texts);
}
export async function getPlaylists(slug: string): Promise<PlaylistSummary[] | null> {
  const [list, texts] = await Promise.all([
    apiGet<PlaylistSummary[]>(`/teams/${encodeURIComponent(slug)}/playlists`),
    reviewTexts(slug),
  ]);
  return list ? list.map((p) => translateSummary(p, texts)) : null;
}
/** One of a team's playlists: `null` when it does not exist (any more) or the API fails. */
export async function findPlaylist(slug: string, id: string): Promise<Playlist | null> {
  const [playlist, texts] = await Promise.all([
    apiGetOptional<Playlist>(
      `/teams/${encodeURIComponent(slug)}/playlists/${encodeURIComponent(id)}`,
    ),
    reviewTexts(slug),
  ]);
  return playlist && translatePlaylist(playlist, texts);
}
/** The public demo's review is written in English: the demo account reads it in its page's
 * language (`demo-review.ts`); everyone else reads a review as it was written. */
async function reviewTexts(slug: string): Promise<DemoTexts | null> {
  const [me, locale] = await Promise.all([getMe().catch(() => null), getLocale()]);
  return demoTexts(locale, me?.demo === true, slug);
}

/** The team's agreement for the signed-in member, whether they gave it or not. */
export async function getTeamAgreement(slug: string): Promise<TeamAgreement | null> {
  return apiGet<TeamAgreement>(`/teams/${encodeURIComponent(slug)}/agreement`);
}
/** The same, for a page that does without it: `null` on any failure. */
export const findTeamAgreement = (slug: string) =>
  apiGetOptional<TeamAgreement>(`/teams/${encodeURIComponent(slug)}/agreement`);

/**
 * What an invitation link leads to, read without signing in: its preview, or `null` when the
 * link is invalid (unknown, expired, used up or revoked: the API does not say which). Throws when
 * the API fails otherwise, so that a broken API does not read as a dead link.
 */
export const findInvitation = cache(async function findInvitation(
  token: string,
): Promise<InvitationPreview | "closed" | null> {
  const response = await fetch(
    `${internalApiUrl()}/team-invitations/${encodeURIComponent(token)}`,
    { cache: "no-store" },
  );
  // A token the API cannot even read (422) is as dead as an unknown one.
  if (response.status === 404 || response.status === 422) return null;
  // Team mode is off on this instance: no link leads anywhere, whatever its token.
  if (response.status === 403) {
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    if (body?.detail === "teams_closed") return "closed";
  }
  if (!response.ok) throw new ApiError(`API team invitation: HTTP ${response.status}`);
  return (await response.json()) as InvitationPreview;
});

/** A step of the way in (`GET /admin/funnel`), and its share of the step before. */
export interface FunnelStep {
  key:
    | "landing"
    | "demo"
    | "steam"
    | "back"
    | "account"
    | "consent"
    | "source"
    | "match"
    | "report";
  /** Null when visits are not counted, and none was in the period. */
  count: number | null;
  /** `reached` out of `of`; both null without a step before to compare with. */
  reached: number | null;
  of: number | null;
}

/** Where players stop, from the landing page to coming back: numbers only. */
export interface Funnel {
  days: number;
  /** The first day of the period (UTC), today being the last. */
  since: string;
  /** Whether visits are counted on this instance (`UNTRADED_SIGNUP_COUNTS`). */
  counting: boolean;
  /** The first day with a visit counted, ever. */
  counted_since: string | null;
  /** Days of the period when a step reached `daily_limit`. */
  full_days: number;
  daily_limit: number;
  steps: FunnelStep[];
  /** Of the returns from Steam, those to an account that existed. */
  known: number;
  /** The invitation requests of the period still waiting. */
  requests: number;
  /** The accounts old enough to have come back, made from `since` to `until`; null when sign-in
   * sessions are too short to tell. */
  returned: {
    since: string;
    until: string;
    accounts: number;
    /** Seen a day or more after they were made. */
    seen_again: number;
    /** Of those, the ones certainly seen within 7 days. */
    first_week: number;
  } | null;
}

/** How a new account gets into this instance (`GET /signup`, `UNTRADED_SIGNUP`). */
export interface Signup {
  /** `open`: signing in with Steam creates an account; `invite`: it needs an invitation; `null`: the
   * API did not say (no answer, an error, an older API), and the texts claim neither. */
  mode: "open" | "invite" | null;
  /** In `open` mode, the beta reached its cap (`UNTRADED_MAX_USERS`): newcomers ask for a place. */
  full: boolean;
  /** Whether the landing page says it was shown (`CountVisit`). */
  counted: boolean;
}

const UNKNOWN: Signup = { mode: null, full: false, counted: false };

/** How a new account gets in, for the texts of the landing page and the demo: never throws. */
export const getSignup = cache(async function getSignup(): Promise<Signup> {
  try {
    // Kept 30 s: every anonymous visit to the home page reads it, and it changes rarely.
    const response = await fetch(`${internalApiUrl()}/signup`, { next: { revalidate: 30 } });
    if (!response.ok) return UNKNOWN;
    const { mode, full, counted } = (await response.json()) as Partial<Signup>;
    if (mode !== "open" && mode !== "invite") return UNKNOWN;
    return { mode, full: mode === "open" && full === true, counted: counted === true };
  } catch {
    return UNKNOWN;
  }
});

/** How many pages of matches the match page reads at most for the player's previous matches (30
 * per page). */
const PREVIOUS_PAGES = 10;

/**
 * The player's matches played before a match, newest first, at most `count` (see
 * `previousMatches`), read page by page from the newest and no further than needed. None when
 * the API fails (`failed`), or when the pages read (at most `PREVIOUS_PAGES`) find nothing played
 * before it: a match too old to tell.
 */
export async function matchesBefore(
  target: { id: string; played_at: string | null },
  count: number,
): Promise<Asked<MatchSummary[]>> {
  const seen: MatchSummary[] = [];
  for (let page = 0; page < PREVIOUS_PAGES; page++) {
    const { data: list, failed } = await apiAsk<MatchList>(matchesPath(page * 30));
    if (!list) return { data: null, failed };
    seen.push(...list.items);
    const found = previousMatches(seen, target, count);
    if (found.length >= count || list.items.length < list.limit) {
      return { data: found, failed: false };
    }
  }
  const found = previousMatches(seen, target, count);
  return { data: found.length > 0 ? found : null, failed: false };
}

/** How many pages of sessions the progress page reads at most (20 per page). */
const PROGRESS_PAGES = 10;

/**
 * The player's sessions, newest first, back to `since` (an instant; `null` for all of them) or
 * until `count` are read. `null` when not signed in.
 */
export async function sessionsBack(
  since: number | null,
  count: number | null,
): Promise<SessionSummary[] | null> {
  const found: SessionSummary[] = [];
  for (let page = 0; page < PROGRESS_PAGES; page++) {
    const list = await apiGet<SessionList>(`/sessions?limit=20&offset=${page * 20}`);
    if (!list) return page === 0 ? null : found;
    found.push(...list.items);
    const oldest = list.items.at(-1);
    if (
      list.items.length < list.limit ||
      !oldest ||
      (since !== null && Date.parse(oldest.started_at) < since) ||
      (count !== null && found.length >= count)
    ) {
      break;
    }
  }
  return found;
}

/** The parts the Untraded Rating adds up from. */
export type RatingPartName =
  | "shooting"
  | "utility"
  | "trade"
  | "objective"
  | "taken"
  | "team"
  | "balance"
  | "baseline";

/** The Untraded Rating of a player in a match: the match rating (what their actions were worth),
 * its margin (half its 95 % interval), the parts it adds up from, and the level (what the player
 * is worth, on the same scale) (`GET /matches/{id}/players/{steam_id}/rating`). */
export interface RatingDetail {
  value: number | null;
  margin: number | null;
  rounds: number | null;
  parts: { part: RatingPartName; points: number }[];
  level?: number | null;
}

/** A player's rating detail, an extra the match page stands without. */
export const askRating = (matchId: string, steamId: string) =>
  apiAsk<RatingDetail>(
    `/matches/${encodeURIComponent(matchId)}/players/${encodeURIComponent(steamId)}/rating`,
  );
