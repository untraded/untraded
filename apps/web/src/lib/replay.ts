// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Round replays for the 2D viewer (`docs/replay-format.md`, version 2), and what the viewer
// computes from them: where a moment falls between samples, where a world point falls on the
// radar, the level, the clock and the bomb. Pure, tested without a browser.
import { PUBLIC_API_PATH } from "./api-path";

export type Side = "CT" | "T";

/** Where world points fall on the map's 1024-pixel radar. */
export interface RadarTransform {
  pos_x: number;
  pos_y: number;
  scale: number;
  /** World `z` under which a point is on the lower level; null for a map with one level. */
  lower_below: number | null;
}

export interface ReplayPlayer {
  steamid: string;
  name: string;
  team: "A" | "B";
  side: Side;
  x: (number | null)[];
  y: (number | null)[];
  z: (number | null)[];
  yaw: (number | null)[];
  hp: (number | null)[];
  armor: (number | null)[];
  alive: (number | null)[];
  flash: (number | null)[];
  scoped: (number | null)[];
  defusing: (number | null)[];
  weapon: (number | null)[];
}

/** A bot that nobody controls has no SteamID and no place: as a victim it is null, and as an attacker
 * it is told from the bomb and the map by the weapon alone (`killerless`). */
export interface ReplayKill {
  tick: number;
  attacker: string | null;
  victim: string | null;
  assister: string | null;
  weapon: string;
  headshot: boolean;
  wallbang: boolean;
  through_smoke: boolean;
  team_kill: boolean;
  attacker_x: number | null;
  attacker_y: number | null;
  attacker_z: number | null;
  victim_x: number | null;
  victim_y: number | null;
  victim_z: number | null;
}

export type GrenadeType = "flash" | "he" | "smoke" | "molotov" | "incendiary" | "decoy";

export interface ReplayGrenade {
  id: number;
  type: GrenadeType;
  thrower: string | null;
  side: Side | null;
  throw_tick: number;
  detonate_tick: number | null;
  /** When a smoke clears or a fire dies out. */
  end_tick: number | null;
  detonate: [number, number, number] | null;
  path: { ticks: number[]; x: number[]; y: number[]; z: number[] };
}

export type BombEventType =
  | "plant_begin"
  | "planted"
  | "defuse_begin"
  | "defused"
  | "exploded"
  | "dropped"
  | "picked_up";

/** One credit of a kill, a plant or a defuse: how much it moved the player's side's chance of
 * winning the round, from -1 to 1. */
export interface ReplaySwing {
  tick: number;
  event: "kill" | "plant" | "defuse";
  player: string;
  side: Side;
  swing: number;
}

/** The counter-terrorists' chance of winning the round over time (`docs/winprob.md`): the curve
 * steps at each event (two points on its tick, before and after) and ends on the result. */
export interface ReplayWinProb {
  model: string;
  ticks: number[];
  p_ct: number[];
  swings: ReplaySwing[];
}

export interface Replay {
  version: number;
  match_id: string;
  round: number;
  map: string;
  tickrate: number;
  radar: RadarTransform | null;
  start_tick: number;
  freeze_end_tick: number;
  end_tick: number;
  winner_side: Side | null;
  reason: string | null;
  ticks: number[];
  weapons: string[];
  players: ReplayPlayer[];
  kills: ReplayKill[];
  grenades: ReplayGrenade[];
  blinds: { tick: number; victim: string; flasher: string | null; duration: number }[];
  bomb: {
    events: { tick: number; type: BombEventType; player: string | null; site: string | null }[];
    planted_at: [number, number, number] | null;
  };
  /** Null for a round the model does not cover (no winner, or an end such as a surrender). */
  winprob: ReplayWinProb | null;
}

/** The format version this viewer reads. */
export const REPLAY_VERSION = 2;

/** Where the viewer fetches a round's replay, past the site's relay (`PUBLIC_API_PATH`). `v` is
 * the format version (the API answers 404 for another). `c` only changes the address the browser
 * caches it under: the relay of Next 16.4.5 sent replays gzipped without their `Content-Encoding`,
 * browsers kept those unreadable copies, and a 304 (same file, same ETag) would keep them for good.
 * The API ignores it; raise it if a broken copy ever has to be dropped again. */
export function replayPath(matchId: string, round: number): string {
  return `/matches/${encodeURIComponent(matchId)}/rounds/${round}/replay?v=${REPLAY_VERSION}&c=2`;
}

/** The address the browser asks for, letter for letter the same on the server (`preload`) and in the
 * page (`fetch`): another one would be fetched twice. */
export function replaySrc(matchId: string, round: number): string {
  return `${PUBLIC_API_PATH}${replayPath(matchId, round)}`;
}

/** How a server's page asks for a file (a replay, a model) ahead of the script that fetches it: as a
 * plain `fetch(address)` does, in mode `cors` with the site's own cookies, which is what `anonymous`
 * means here. Without it, the browser would keep the two requests apart. */
export const FETCHED = { as: "fetch", crossOrigin: "anonymous" } as const;

/** The map we draw that a name stands for, however it is written (`workshop/123/DE_Nuke`); null for
 * any other. */
function drawnMap(name: string | null | undefined): string | null {
  const map = name?.split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  return RADAR_MAPS.has(map) ? map : null;
}

/** A replay as the API answered it, or what the viewer says instead: `missing` (none for this
 * round), `failed` (any other answer, a body that is not JSON, such as a gzipped body sent
 * without its `Content-Encoding`, or another format version). `map`: the match's; a round played on
 * another map we draw is not this match's, and is never shown as its own. In doubt (either map
 * unknown), the replay is shown. Never throws. */
export async function readReplay(
  response: Response,
  map: string | null = null,
): Promise<Replay | "missing" | "failed"> {
  if (response.status === 404) return "missing";
  if (!response.ok) return "failed";
  try {
    const data = (await response.json()) as Replay | null;
    if (data?.version !== REPLAY_VERSION) return "failed";
    const [asked, played] = [drawnMap(map), drawnMap(data.map)];
    return asked && played && asked !== played ? "missing" : data;
  } catch {
    return "failed";
  }
}
/** Premier: a round lasts 1:55 after the freeze time, the bomb 40 s once planted. */
export const ROUND_SECONDS = 115;
export const BOMB_SECONDS = 40;
/** Radius of a smoke and of a fire, in world units (close enough to draw them). */
export const SMOKE_RADIUS = 144;
export const FIRE_RADIUS = 120;
/** Maps whose radar has a lower level (`/radars/{map}_lower.svg`). */
export const TWO_LEVELS = new Set(["de_nuke", "de_train", "de_vertigo"]);
/** Maps with one of our radars (`/radars/{map}.svg`). */
export const RADAR_MAPS = new Set([
  "de_ancient",
  "de_anubis",
  "de_cache",
  "de_dust2",
  "de_inferno",
  "de_mirage",
  "de_nuke",
  "de_overpass",
  "de_train",
  "de_vertigo",
]);

/** Two samples around a tick and how far between them: `i0 = i1` at the ends. */
export interface Sample {
  i0: number;
  i1: number;
  f: number;
}

export function sampleAt(ticks: number[], tick: number): Sample {
  const last = ticks.length - 1;
  if (last < 0 || tick <= (ticks[0] ?? 0)) return { i0: 0, i1: 0, f: 0 };
  if (tick >= (ticks[last] ?? 0)) return { i0: last, i1: last, f: 0 };
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((ticks[mid] ?? 0) <= tick) lo = mid;
    else hi = mid;
  }
  const a = ticks[lo] ?? 0;
  const b = ticks[hi] ?? a;
  return { i0: lo, i1: hi, f: b === a ? 0 : (tick - a) / (b - a) };
}

/** A value between two samples; the known one when the other is missing. */
export function between(values: (number | null)[], { i0, i1, f }: Sample): number | null {
  const a = values[i0] ?? null;
  const b = values[i1] ?? null;
  if (a === null) return b;
  if (b === null) return a;
  return a + (b - a) * f;
}

/** An angle between two samples, the short way round (359° to 1° goes through 0°). */
export function angleBetween(values: (number | null)[], { i0, i1, f }: Sample): number | null {
  const a = values[i0] ?? null;
  const b = values[i1] ?? null;
  if (a === null) return b;
  if (b === null) return a;
  const turn = ((((b - a) % 360) + 540) % 360) - 180;
  return a + turn * f;
}

/** The state at the nearer sample: for what does not blend (alive, weapon). */
export function nearest<T>(values: (T | null)[], { i0, i1, f }: Sample): T | null {
  return (f < 0.5 ? values[i0] : values[i1]) ?? null;
}

/**
 * World to the 1024-pixel frame the radars are drawn in: the map's transform, or, when the map has
 * none (`radar: null`), a square fit on everything that moves in the round.
 */
export interface Frame {
  toPixel: (x: number, y: number) => [number, number];
  /** Pixels per world unit. */
  scale: number;
  /** Whether the frame is the map's: then a radar can be drawn under it. */
  radar: boolean;
}

export function frameOf(replay: Pick<Replay, "radar" | "players">): Frame {
  const r = replay.radar;
  if (r) {
    return {
      toPixel: (x, y) => [(x - r.pos_x) / r.scale, (r.pos_y - y) / r.scale],
      scale: 1 / r.scale,
      radar: true,
    };
  }
  let x0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const player of replay.players) {
    player.x.forEach((x, i) => {
      const y = player.y[i];
      if (x === null || y === null || y === undefined) return;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    });
  }
  if (!Number.isFinite(x0)) return { toPixel: () => [512, 512], scale: 1, radar: false };
  // A margin of 6 % around the round's extent, centred in the square.
  const span = Math.max(x1 - x0, y1 - y0, 1) * 1.12;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const scale = 1024 / span;
  return {
    toPixel: (x, y) => [512 + (x - cx) * scale, 512 - (y - cy) * scale],
    scale,
    radar: false,
  };
}

export type Level = "upper" | "lower";

export function levelOf(replay: Pick<Replay, "radar">, z: number | null): Level {
  const below = replay.radar?.lower_below;
  return below !== null && below !== undefined && z !== null && z < below ? "lower" : "upper";
}

/** What the clock shows: the buy time left, the round time left, or the bomb's. */
export function clock(
  replay: Pick<Replay, "tickrate" | "freeze_end_tick" | "bomb">,
  tick: number,
): { kind: "freeze" | "round" | "bomb"; seconds: number } {
  const planted = replay.bomb.events.find((e) => e.type === "planted");
  if (planted && tick >= planted.tick) {
    return { kind: "bomb", seconds: BOMB_SECONDS - (tick - planted.tick) / replay.tickrate };
  }
  if (tick < replay.freeze_end_tick) {
    return { kind: "freeze", seconds: (replay.freeze_end_tick - tick) / replay.tickrate };
  }
  return {
    kind: "round",
    seconds: ROUND_SECONDS - (tick - replay.freeze_end_tick) / replay.tickrate,
  };
}

/** Seconds as the game's clock writes them: `1:05`, never below `0:00`. */
export function clockText(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Our radar for a map's level, in `public/radars/` (`docs/replay-format.md`). */
export function radarSrc(map: string, level: Level): string {
  return `/radars/${map}${level === "lower" ? "_lower" : ""}.svg`;
}

/** The longest stretch of wall time one frame of playback covers, in ms: after a pause in the
 * frames (a hidden tab, a busy page), the playback goes on from where it was instead of leaping. */
export const MAX_STEP_MS = 100;

/** Who carries the bomb at a tick: `null` once dropped or planted, or when unknown. */
export function bombCarrier(replay: Pick<Replay, "bomb">, tick: number): string | null {
  let carrier: string | null = null;
  for (const event of replay.bomb.events) {
    if (event.tick > tick) break;
    if (event.type === "picked_up") carrier = event.player;
    if (event.type === "dropped" || event.type === "planted") carrier = null;
  }
  return carrier;
}

/** The weapons the viewer names in the player's language; the guns keep their own name. */
export type WeaponKind = "knife" | "c4" | GrenadeType;

const WEAPON_KINDS: [RegExp, WeaponKind][] = [
  [/knife|bayonet|karambit|dagger/i, "knife"],
  [/^c4|c4 explosive|planted_c4/i, "c4"],
  [/^flashbang/i, "flash"],
  [/^smoke/i, "smoke"],
  [/^high explosive|^hegrenade/i, "he"],
  [/^inc(endiary |)grenade/i, "incendiary"],
  // A fire's kills are the game's "inferno", whoever threw it.
  [/^molotov|^inferno/i, "molotov"],
  [/^decoy/i, "decoy"],
];

/** A weapon in hand (`Smoke Grenade`) or of a kill (`hegrenade`), when it is not a gun. */
export function weaponKind(name: string | null | undefined): WeaponKind | null {
  if (!name) return null;
  return WEAPON_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** Kill weapons come with their internal names (`ak47`): the usual ones, as players say them. */
const KILL_WEAPONS: Record<string, string> = {
  ak47: "AK-47",
  m4a1: "M4A4",
  m4a1_silencer: "M4A1-S",
  awp: "AWP",
  ssg08: "SSG 08",
  deagle: "Desert Eagle",
  glock: "Glock-18",
  usp_silencer: "USP-S",
  hkp2000: "P2000",
  p250: "P250",
  fiveseven: "Five-SeveN",
  tec9: "Tec-9",
  cz75a: "CZ75-Auto",
  elite: "Dual Berettas",
  revolver: "R8 Revolver",
  galilar: "Galil AR",
  famas: "FAMAS",
  sg556: "SG 553",
  aug: "AUG",
  mac10: "MAC-10",
  mp9: "MP9",
  mp7: "MP7",
  mp5sd: "MP5-SD",
  ump45: "UMP-45",
  p90: "P90",
  bizon: "PP-Bizon",
  nova: "Nova",
  xm1014: "XM1014",
  mag7: "MAG-7",
  sawedoff: "Sawed-Off",
  m249: "M249",
  negev: "Negev",
  g3sg1: "G3SG1",
  scar20: "SCAR-20",
  taser: "Zeus x27",
};

/** A gun's name from its internal one, with its silencer off (`usp_silencer_off`) or on. */
function gunName(weapon: string): string | null {
  const gun = weapon.replace(/_silencer_off$/, "_silencer");
  return Object.hasOwn(KILL_WEAPONS, gun) ? (KILL_WEAPONS[gun] ?? null) : null;
}

/** Who or what killed when a kill has no attacker. A gun or a knife was in the hands of someone
 * without a SteamID: a bot. A grenade or a fire may also be of a player who has left since: nobody
 * can say. */
export function killerless(weapon: string): "bomb" | "world" | "bot" | "unknown" {
  const kind = weaponKind(weapon);
  if (kind === "c4") return "bomb";
  if (weapon === "world") return "world";
  return kind === "knife" || gunName(weapon) !== null ? "bot" : "unknown";
}

/** A weapon as the viewer writes it, in hand or of a kill; `null` for none, or for the map's own
 * kills (a fall). */
export function weaponName(
  name: string | null | undefined,
  labels: Record<WeaponKind, string>,
): string | null {
  if (!name || name === "world") return null;
  const kind = weaponKind(name);
  return kind ? labels[kind] : (gunName(name) ?? name);
}
