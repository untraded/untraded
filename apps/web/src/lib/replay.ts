// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Round replays for the 2D viewer (`docs/replay-format.md`, version 2), and what the viewer
// computes from them: where a moment falls between samples, where a world point falls on the
// radar, the level, the clock and the bomb. Pure, tested without a browser.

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

export interface ReplayKill {
  tick: number;
  /** Null for the bomb, the map, and a bot. */
  attacker: string | null;
  /** Null for a bot nobody controlled, whose place is then unknown too. */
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

/** A replay as the API answered it, or what the viewer says instead: `missing` (none for this
 * round), `failed` (any other answer, a body that is not JSON, such as a gzipped body sent
 * without its `Content-Encoding`, or another format version). Never throws. */
export async function readReplay(response: Response): Promise<Replay | "missing" | "failed"> {
  if (response.status === 404) return "missing";
  if (!response.ok) return "failed";
  try {
    const data = (await response.json()) as Replay | null;
    return data?.version === REPLAY_VERSION ? data : "failed";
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

/** Whether the round is drawn on two levels: a map with a lower level, and its transform. */
export function hasLevels(replay: Pick<Replay, "radar">): boolean {
  return replay.radar?.lower_below !== null && replay.radar?.lower_below !== undefined;
}

export function levelOf(replay: Pick<Replay, "radar">, z: number | null): Level {
  const below = replay.radar?.lower_below;
  return below !== null && below !== undefined && z !== null && z < below ? "lower" : "upper";
}

/**
 * The level a player stands on at a tick, for the viewer to show it on its own. Where their height
 * is not known at that moment (no sample yet, dead), their last known height counts, else the
 * next one; upper when there is none, or when the map has one level.
 */
export function levelAt(
  replay: Pick<Replay, "radar" | "ticks" | "players">,
  steamid: string | null,
  tick: number,
): Level {
  const player = replay.players.find((p) => p.steamid === steamid);
  if (!player || !hasLevels(replay)) return "upper";
  const sample = sampleAt(replay.ticks, tick);
  let z = between(player.z, sample);
  for (let i = sample.i0; z === null && i >= 0; i--) z = player.z[i] ?? null;
  for (let i = sample.i1; z === null && i < player.z.length; i++) z = player.z[i] ?? null;
  return levelOf(replay, z);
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

/** Where the playback is `elapsed` ms of wall time after `tick`, at `speed`: never past `end`. */
export function playbackStep(
  replay: Pick<Replay, "tickrate" | "end_tick">,
  tick: number,
  elapsed: number,
  speed: number,
): number {
  const ms = Math.min(MAX_STEP_MS, Math.max(0, elapsed));
  return Math.min(replay.end_tick, tick + (ms / 1000) * replay.tickrate * speed);
}

/** Each player's side, by Steam ID (the first entry wins, as a search would find it). */
export function sidesById(players: readonly Pick<ReplayPlayer, "steamid" | "side">[]) {
  const sides = new Map<string, Side>();
  for (const player of players) {
    if (!sides.has(player.steamid)) sides.set(player.steamid, player.side);
  }
  return sides;
}

/** The players in drawing order: as listed, the highlighted one last (on top). */
export function focusLast<T extends Pick<ReplayPlayer, "steamid">>(
  players: readonly T[],
  focus: string | null,
): T[] {
  const others = players.filter((p) => p.steamid !== focus);
  const focused = players.filter((p) => p.steamid === focus);
  return others.concat(focused);
}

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

/** The tick the viewer opens on: the one asked for, within the round, else the freeze end. */
export function startTick(
  replay: Pick<Replay, "start_tick" | "end_tick" | "freeze_end_tick">,
  asked: number | null,
): number {
  if (asked === null || !Number.isFinite(asked)) return replay.freeze_end_tick;
  return Math.min(replay.end_tick, Math.max(replay.start_tick, asked));
}

/**
 * Whether a kill of the round is the death of a bot. Either the victim has no id, or the player
 * had already died in the round: nobody comes back within a round, so they had taken over a bot of
 * their team, and it is the bot that dies (`docs/canonical-tables.md`, `victim_bot`).
 */
function isBotDeath<K extends Pick<ReplayKill, "victim">>(kills: readonly K[], kill: K): boolean {
  return kill.victim === null || kills.find((k) => k.victim === kill.victim) !== kill;
}

/**
 * The kill at a moment to review, if it is one: the highlighted player's kill or death within a
 * second of `moment`. Null otherwise: the moment is something else (a flash on a teammate, a
 * position), and a nearby kill of others would read as the wrong proof.
 */
export function momentKill(
  replay: Pick<Replay, "kills" | "tickrate">,
  moment: number,
  focus: string | null,
): ReplayKill | null {
  if (focus === null) return null;
  const near = replay.kills
    .filter((kill) => Math.abs(kill.tick - moment) <= replay.tickrate)
    .sort((a, b) => Math.abs(a.tick - moment) - Math.abs(b.tick - moment));
  return (
    near.find((kill) =>
      // The death of a bot they had taken over is not theirs, even by its own hand.
      kill.victim === focus ? !isBotDeath(replay.kills, kill) : kill.attacker === focus,
    ) ?? null
  );
}

/** How a kill reads: the player killed someone, was killed by someone, died of the bomb or the
 * map (no attacker), of something the replay does not tell (no cause), or by their own hand (their
 * grenade, a fall). */
export type KillStory =
  | { kind: "kills" | "killed" }
  | { kind: "dies"; cause: "bomb" | "world" | null }
  | { kind: "suicide"; grenade: boolean };

export function killStory(
  kill: Pick<ReplayKill, "attacker" | "victim" | "weapon">,
  focus: string | null,
): KillStory {
  if (kill.attacker !== null && kill.attacker === kill.victim) {
    return { kind: "suicide", grenade: /grenade|inferno|molotov/.test(kill.weapon) };
  }
  const bomb = weaponKind(kill.weapon) === "c4";
  if (bomb || kill.weapon === "world") {
    return { kind: "dies", cause: bomb ? "bomb" : "world" };
  }
  // A gun or a knife needs a hand: with no attacker, a bot's. A grenade or a fire does not say
  // whose it was.
  if (kill.attacker === null && !isHeld(kill.weapon)) return { kind: "dies", cause: null };
  return { kind: kill.attacker !== null && kill.attacker === focus ? "kills" : "killed" };
}

/** Who a kill of the round names, in words. A player without an id is a bot, never the map; the
 * killer is null when the replay does not tell who or what killed: only the death is said. */
export function killNames<K extends Pick<ReplayKill, "attacker" | "victim" | "weapon">>(
  kills: readonly K[],
  kill: K,
  name: (steamid: string) => string,
  labels: { bot: string; world: string },
): { attacker: string | null; victim: string } {
  const victim = kill.victim === null || isBotDeath(kills, kill) ? labels.bot : name(kill.victim);
  if (kill.attacker !== null) {
    // By their own hand: the same one twice, a bot taken over included.
    return { attacker: kill.attacker === kill.victim ? victim : name(kill.attacker), victim };
  }
  const story = killStory(kill, null);
  if (story.kind !== "dies") return { attacker: labels.bot, victim };
  return { attacker: story.cause === null ? null : labels.world, victim };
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

/** Whether a kill's weapon is a gun or a knife, one we know: nothing is said of the others. */
function isHeld(weapon: string): boolean {
  return gunName(weapon) !== null || weaponKind(weapon) === "knife";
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
