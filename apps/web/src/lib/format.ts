// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Display helpers, pure (tested without a browser).

import type { Locale } from "@/i18n/locale";
import type { Comparison, MatchStatus, PlayerLine, Result } from "./api";

const DASH = "–";

/** The minus sign (U+2212) every signed figure is written with, never the hyphen. */
export const MINUS = "−";

// Building an `Intl` formatter costs far more than using one, and a page formats hundreds of
// values: each formatter is built once per locale, options and time zone (the options carry the
// time zone), then reused. They hold no user data, so sharing them across requests is safe. The
// time zone comes from a cookie, and `Intl` accepts many spellings of one zone: past `MAX_SHARED`
// formatters a cache starts over, so a client cannot grow it without bound.
const MAX_SHARED = 500;
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function shared<T>(cache: Map<string, T>, key: string, build: () => T): T {
  let format = cache.get(key);
  if (!format) {
    if (cache.size >= MAX_SHARED) cache.clear();
    format = build();
    cache.set(key, format);
  }
  return format;
}

/** The shared number formatter for a locale and options. */
function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  return shared(numberFormats, `${locale}|${JSON.stringify(options)}`, () => {
    return new Intl.NumberFormat(locale, options);
  });
}

/** The shared date formatter for a locale and options (time zone included). */
function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return shared(dateFormats, `${locale}|${JSON.stringify(options)}`, () => {
    return new Intl.DateTimeFormat(locale, options);
  });
}

/** A number with `digits` decimals in the user's language, or a dash when undefined. */
export function number(value: number | null | undefined, locale: Locale, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return numberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** KAST and other shares, stored as 0 to 100. */
export function percent(value: number | null | undefined, locale: Locale): string {
  return value === null || value === undefined
    ? DASH
    : `${number(value, locale, 0)}${percentSign(locale)}`;
}

/** The percent sign after a number: a space that never breaks before it in French, none in
 * English. The only place that knows. */
export const percentSign = (locale: Locale): string => (locale === "fr" ? "\u00a0%" : "%");

/** A number rounded as `number()` writes it with `digits` decimals (half away from zero). */
function rounded(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

/**
 * The one way a difference is written: `+` above zero, the minus sign `−` below, no sign when it
 * rounds to zero, with `digits` decimals and an optional `suffix` (`" pts"`, `percentSign()`). The sign
 * always follows the number (a value minus its reference: `+` is higher, `−` is lower), never
 * whether that is better: a word and a colour say that. A dash when there is no number.
 */
export function signed(
  value: number | null | undefined,
  locale: Locale,
  digits = 0,
  suffix = "",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const shown = rounded(value, digits);
  const text = `${number(Math.abs(shown), locale, digits)}${suffix}`;
  return shown > 0 ? `+${text}` : shown < 0 ? `${MINUS}${text}` : text;
}

/**
 * `value` minus `reference` as the page shows them, `value` with `valueDigits` decimals and
 * `reference` with `digits`: each is rounded first, so that the difference never contradicts the
 * two figures beside it (51.1 against 71.5 is −20.4, even when the exact values give −20.35).
 * Rounded to the larger of the two; `null` without both.
 */
export function shownDifference(
  value: number | null | undefined,
  reference: number | null | undefined,
  digits: number,
  valueDigits = digits,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (reference === null || reference === undefined || !Number.isFinite(reference)) return null;
  const places = Math.max(digits, valueDigits);
  return rounded(rounded(value, valueDigits) - rounded(reference, digits), places);
}

/** Kills minus deaths, signed: `+6`, `−4`, `0`. */
export function killDiff(line: PlayerLine | null, locale: Locale = "en"): string {
  if (!line || line.kills === null || line.deaths === null) return DASH;
  return signed(line.kills - line.deaths, locale);
}

export function dateTime(iso: string | null, locale: Locale, timeZone: string): string {
  if (!iso) return DASH;
  return dateFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(iso));
}

/** A navmesh place name as the advice shows it: a bombsite through `site` (`BombsiteB` → `site("B")`,
 * "site B"), any other place as the engine names it. Empty when there is no place. */
export function placeName(
  place: string | null | undefined,
  site: (letter: string) => string,
): string {
  if (!place) return "";
  const found = /^Bombsite([A-Za-z])$/.exec(place);
  return found?.[1] ? site(found[1].toUpperCase()) : place;
}

/** `de_mirage` → `Mirage`. */
export function mapName(map: string | null): string {
  if (!map) return DASH;
  const name = map.replace(/^(de|cs|ar)_/, "").replaceAll("_", " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The score seen from the player's team, when known. */
export function score(
  scoreA: number | null,
  scoreB: number | null,
  team: "A" | "B" | null,
): string {
  if (scoreA === null || scoreB === null) return DASH;
  return team === "B" ? `${scoreB} – ${scoreA}` : `${scoreA} – ${scoreB}`;
}

/** Decimals and suffix of a metric's values, from its unit and how it is compared. */
export function style(
  unit: string,
  basis: Comparison["basis"],
): { digits: number; suffix: string } {
  if (basis === "per_round") return { digits: 2, suffix: "" };
  switch (unit) {
    case "pct":
      return { digits: 1, suffix: "%" };
    case "damage_per_round":
      return { digits: 1, suffix: "" };
    case "seconds":
      return { digits: 2, suffix: "\u00a0s" };
    case "dollars":
      return { digits: 0, suffix: "\u00a0$" };
    case "units":
      return { digits: 0, suffix: "" };
    default:
      return { digits: 2, suffix: "" };
  }
}

/** A metric value, as its unit reads. */
export function metric(
  value: number | null,
  unit: string,
  basis: Comparison["basis"],
  locale: Locale,
): string {
  if (value === null || !Number.isFinite(value)) return DASH;
  const { digits, suffix } = style(unit, basis);
  return `${number(value, locale, digits)}${suffix === "%" ? percentSign(locale) : suffix}`;
}

/** Whether a metric's values are shares written in % (KAST, a success rate): a difference
 * between two of them is written in points. */
export function isShare(unit: string, basis: Comparison["basis"]): boolean {
  return unit === "pct" && basis !== "per_round";
}

/**
 * A difference between two values of a metric, signed as `signed()`, in the metric's unit and
 * decimals: `+0.07`, `−4.00 s`, and in points between two shares (`−9.0 pts`, never `−9.0 %`).
 */
export function delta(
  value: number | null,
  unit: string,
  basis: Comparison["basis"],
  locale: Locale,
): string {
  const { digits, suffix } = style(unit, basis);
  return signed(value, locale, digits, isShare(unit, basis) ? "\u00a0pts" : suffix);
}

/**
 * The session minus the reference, as the page shows both (see `shownDifference()`): the
 * difference every gap in units is written and judged from. The API's `delta` when either value
 * is missing.
 */
export function difference(comparison: Comparison): number | null {
  const { session, reference, unit, basis } = comparison;
  if (session === null || reference === null) return comparison.delta;
  return shownDifference(session, reference, style(unit, basis).digits);
}

/** The session's gap to its reference, in the metric's unit (points between two shares). */
export function deltaOf(comparison: Comparison, locale: Locale): string {
  return delta(difference(comparison), comparison.unit, comparison.basis, locale);
}

/** `base.adr` → `base`: the family a metric belongs to. */
export function family(metricId: string): string {
  return metricId.split(".")[0] ?? metricId;
}

export function dateRange(
  startIso: string,
  endIso: string,
  locale: Locale,
  timeZone: string,
): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const day = dateFormat(locale, { dateStyle: "medium", timeZone });
  const time = dateFormat(locale, { timeStyle: "short", timeZone });
  return day.format(start) === day.format(end)
    ? `${day.format(start)}, ${time.format(start)} – ${time.format(end)}`
    : `${dateTime(startIso, locale, timeZone)} – ${dateTime(endIso, locale, timeZone)}`;
}

/** A calendar day (`2026-10-18`), as written in the user's language. */
export function day(isoDate: string, locale: Locale): string {
  const [year = 0, month = 1, date = 1] = isoDate.split("-").map(Number);
  return dateFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, date)),
  );
}

export type Trend = "better" | "worse" | "same";

/** Whether the session improves on the reference, judged on the difference as displayed. */
export function trend(comparison: Comparison): Trend {
  const { better, unit, basis } = comparison;
  const value = difference(comparison);
  if (value === null || better === "neutral") return "same";
  const shown = rounded(value, style(unit, basis).digits);
  if (shown === 0) return "same";
  return shown > 0 === (better === "higher") ? "better" : "worse";
}

/**
 * A gap in words, for a reader (key of `sessions.gapSaid`), with the figure without its sign: a
 * bare "+0.05" was read as a gain where less is better. "Too much" is said only of what is judged
 * worse. `null` for a gap that shows as nothing.
 */
export function gapWords(
  gap: string,
  better: Comparison["better"],
  judged: Trend,
): { way: "tooMuch" | "more" | "less"; size: string } | null {
  const above = gap.startsWith("+");
  if (!above && !gap.startsWith(MINUS)) return null;
  const tooMuch = above && better === "lower" && judged === "worse";
  return { way: tooMuch ? "tooMuch" : above ? "more" : "less", size: gap.slice(1) };
}

/** The word a trend is read with, a key of `sessions` (`better`, `worse`, `stable`). */
export const TREND_WORD: Record<Trend, "better" | "worse" | "stable"> = {
  better: "better",
  worse: "worse",
  same: "stable",
};

/** Which way a number moved (`+` up, `−` down), whatever is better. */
export type Direction = "up" | "down" | "flat";

/** The direction of a difference, once rounded to `digits` decimals as displayed. */
export function direction(value: number | null | undefined, digits = 0): Direction {
  if (value === null || value === undefined || !Number.isFinite(value)) return "flat";
  const shown = rounded(value, digits);
  return shown > 0 ? "up" : shown < 0 ? "down" : "flat";
}

/** The arrow of a direction: which way the number went (▲ higher, ▼ lower), never whether that
 * is better; none when it did not move. */
export const DIRECTION_ARROW: Record<Direction, string> = { up: "▲", down: "▼", flat: "" };

/** Below this share of the reference (in %), a gap reads as stable. */
const STABLE_GAP = 5;

/**
 * How far the session is from the reference, in % of the reference, oriented so that a positive
 * gap is always an improvement (whatever way the metric runs): what ranks the metrics and points
 * the gap bars, never written as is (`relativeGap()` is). `null` when there is nothing to
 * compare, when the reference is zero, or for a neutral metric (no better way).
 */
export function gap(comparison: Comparison): number | null {
  const { session, reference, better } = comparison;
  if (session === null || reference === null || reference === 0 || better === "neutral") {
    return null;
  }
  const share = ((session - reference) / Math.abs(reference)) * 100;
  return better === "higher" ? share : -share;
}

/**
 * The verdict on a session's gap to its reference, judged on what the page writes: "same" when the
 * two values show as the same figure, else the relative gap of the values as shown, oriented
 * (positive = better), with its stable band; the exact oriented `gap()` when the reference shows
 * as zero. So a written "0.00" is never judged, and a written "+3 %" is never "better".
 */
export function verdict(comparison: Comparison): Trend {
  const { better, unit, basis } = comparison;
  if (better === "neutral") return "same";
  const shown = difference(comparison);
  if (shown === null || rounded(shown, style(unit, basis).digits) === 0) return "same";
  const oriented = shownGap(comparison);
  // A zero reference has no share: judged on the difference in units.
  return oriented === null ? trend(comparison) : gapTrend(oriented);
}

/**
 * The oriented gap (positive = better) of what the page writes: the relative gap of the values as
 * shown, in whole percent for a metric written in % (as `gapPercent` rounds it, so "+5 %" is
 * always judged alike), the exact `gap()` when the reference shows as zero. What judges, points
 * the bars and ranks the metric list; `null` when there is no share at all.
 */
export function shownGap(comparison: Comparison): number | null {
  const { better, unit, basis } = comparison;
  if (better === "neutral") return null;
  const share = relativeGap(comparison);
  if (share === null) return gap(comparison);
  const written = isShare(unit, basis) ? share : rounded(share, 0);
  return better === "higher" ? written : -written;
}

/** The trend of an oriented gap, with a stable band around zero. */
export function gapTrend(value: number | null): Trend {
  if (value === null || Math.abs(value) < STABLE_GAP) return "same";
  return value > 0 ? "better" : "worse";
}

/**
 * `value` minus `reference`, in % of the reference, signed as the number moves: 0.20 against
 * 0.13 is +54 %, whether more or less is better. `null` without both or for a zero reference.
 */
export function relative(
  value: number | null | undefined,
  reference: number | null | undefined,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (reference === null || reference === undefined || !Number.isFinite(reference)) return null;
  if (reference === 0) return null;
  return ((value - reference) / Math.abs(reference)) * 100;
}

/**
 * The session's gap to the reference in % of the reference, signed as the number moves, from the
 * two values as the page shows them (0.20 against 0.13 is +54 %, whatever their further
 * decimals); `null` when the reference shows as zero. Only what is written: the
 * oriented `gap()` ranks the metrics and judges them.
 */
export function relativeGap(comparison: Comparison): number | null {
  const { session, reference, unit, basis } = comparison;
  const { digits } = style(unit, basis);
  const shown = (x: number | null) =>
    x === null || !Number.isFinite(x) ? null : rounded(x, digits);
  return relative(shown(session), shown(reference));
}

/** A relative gap, signed, in whole percent: `+12 %`, `−24 %`. */
export function gapPercent(value: number | null, locale: Locale): string {
  return signed(value, locale, 0, percentSign(locale));
}

/**
 * How a session's gap to its reference is written in the list of every metric: in points between
 * two shares (`−9.0 pts`), in % of the reference otherwise (`+54 %`), in units when the reference
 * shows as zero; signed as the number moves.
 */
export function referenceGap(comparison: Comparison, locale: Locale): string {
  const share = relativeGap(comparison);
  // A reference that shows as zero has no share of it: the gap is then written in units.
  return isShare(comparison.unit, comparison.basis) || share === null
    ? deltaOf(comparison, locale)
    : gapPercent(share, locale);
}

/** A day without the year, for titles: `20 oct.`, `Oct 20`. */
export function shortDay(iso: string, locale: Locale, timeZone: string): string {
  return dateFormat(locale, { day: "numeric", month: "short", timeZone }).format(new Date(iso));
}

/** A time of day: `23:00`, `11:00 PM`. */
export function time(iso: string | null, locale: Locale, timeZone: string): string {
  if (!iso) return DASH;
  return dateFormat(locale, { timeStyle: "short", timeZone }).format(new Date(iso));
}

/** Whether a time of day is written in two halves of twelve hours, and so half as long again. */
export function twelveHours(locale: Locale): boolean {
  return dateFormat(locale, { timeStyle: "short" }).resolvedOptions().hour12 === true;
}

/**
 * The one threshold of the metric list: a rate or an average over fewer cases (`cases`, from the
 * API), or a count the reference expects fewer times over the session's rounds, is not ranked.
 * This is a display rule; the advice engine has its own (`advice.min_events`).
 */
export const MIN_CASES = 5;

/** Below this many cases, a ranked rate still says what it stands on ("over 7 cases"). */
export const FEW_CASES = 10;

/**
 * How a metric compares to its reference in the list of every metric:
 * - `ranked`: as an oriented % gap, eligible for "what stands out";
 * - `units`: a signed metric, compared by its difference in units, never ranked;
 * - `few`: a rate or an average over fewer than `MIN_CASES` cases this session;
 * - `rare`: a count the reference expects fewer than `MIN_CASES` times this session;
 * - `neutral`: no better way; `none`: nothing to compare (no value or reference, or a zero one).
 */
export type GapKind = "ranked" | "units" | "few" | "rare" | "neutral" | "none";

export function compare(
  comparison: Comparison,
  rounds: number,
): { kind: GapKind; gap: number | null } {
  const { session, reference, better, unit, basis, cases } = comparison;
  if (better === "neutral") return { kind: "neutral", gap: null };
  if (session === null || reference === null) return { kind: "none", gap: null };
  if (comparison.signed) return { kind: "units", gap: null };
  if (cases !== null && cases < MIN_CASES) return { kind: "few", gap: null };
  if (unit === "count" && basis === "per_round" && Math.abs(reference) * rounds < MIN_CASES) {
    return { kind: "rare", gap: null };
  }
  const value = gap(comparison);
  return value === null ? { kind: "none", gap: null } : { kind: "ranked", gap: value };
}

/** A size in bytes, in the largest unit that keeps it above 1: `412 Mo`, `48 GB`. Decimal units
 * (1 MB = 1,000,000 bytes), as the API and the proxy count the upload limit: 400 MB is
 * `400_000_000` bytes, shown as `400 Mo`. */
export function bytes(value: number | null | undefined, locale: Locale): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
  let size = value;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit += 1;
  }
  return numberFormat(locale, {
    style: "unit",
    unit: units[unit],
    unitDisplay: "short",
    maximumFractionDigits: size < 100 && unit > 0 ? 1 : 0,
  }).format(size);
}

/** The calendar day of an instant in a time zone: `2026-10-20`. */
export function localDate(iso: string, timeZone: string): string {
  // `en-CA` writes dates as YYYY-MM-DD.
  return dateFormat("en-CA", { dateStyle: "short", timeZone }).format(new Date(iso));
}

/** The Monday of the week a calendar day belongs to (weeks run Monday to Sunday). */
export function monday(isoDate: string): string {
  const [year = 0, month = 1, date = 1] = isoDate.split("-").map(Number);
  const day = new Date(Date.UTC(year, month - 1, date));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** Items grouped by the week they start in, in the user's time zone, keeping their order. */
export function byWeek<T extends { started_at: string }>(
  items: T[],
  timeZone: string,
): { monday: string; items: T[] }[] {
  const weeks: { monday: string; items: T[] }[] = [];
  for (const item of items) {
    const week = monday(localDate(item.started_at, timeZone));
    const last = weeks.at(-1);
    if (last?.monday === week) last.items.push(item);
    else weeks.push({ monday: week, items: [item] });
  }
  return weeks;
}

/** A day with its weekday, without the year: `mar. 20 oct.`, `Tue, Oct 20`. */
export function weekdayDay(iso: string, locale: Locale, timeZone: string): string {
  return dateFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone,
  }).format(new Date(iso));
}

/** From one time to another, with the end's day when it falls on another one. */
export function hours(startIso: string, endIso: string, locale: Locale, timeZone: string): string {
  const end =
    localDate(startIso, timeZone) === localDate(endIso, timeZone)
      ? time(endIso, locale, timeZone)
      : `${shortDay(endIso, locale, timeZone)} ${time(endIso, locale, timeZone)}`;
  return `${time(startIso, locale, timeZone)} – ${end}`;
}

/** How far back the list of matches groups: the first period that holds a match wins. */
export const PERIODS = [
  "today",
  "yesterday",
  "thisWeek",
  "lastWeek",
  "thisMonth",
  "older",
] as const;
export type Period = (typeof PERIODS)[number];

/** A calendar day `days` before another one: `2026-10-20`, 1 → `2026-10-19`. */
function daysBefore(isoDate: string, days: number): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) - days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * Which period an instant falls in, seen from `now` in the user's time zone: today, yesterday,
 * this week and last week (Monday to Sunday), the last 30 days, then older. An unknown date is
 * older.
 */
export function period(iso: string | null, now: string, timeZone: string): Period {
  if (!iso) return "older";
  const day = localDate(iso, timeZone);
  const today = localDate(now, timeZone);
  const week = monday(today);
  if (day >= today) return "today";
  if (day === daysBefore(today, 1)) return "yesterday";
  if (day >= week) return "thisWeek";
  if (day >= daysBefore(week, 7)) return "lastWeek";
  if (day >= daysBefore(today, 30)) return "thisMonth";
  return "older";
}

/** Items grouped by period, newest first as given, keeping their order. */
export function byPeriod<T extends { played_at: string | null }>(
  items: T[],
  now: string,
  timeZone: string,
): { period: Period; items: T[] }[] {
  const groups: { period: Period; items: T[] }[] = [];
  for (const item of items) {
    const found = period(item.played_at, now, timeZone);
    const last = groups.at(-1);
    if (last?.period === found) last.items.push(item);
    else groups.push({ period: found, items: [item] });
  }
  return groups;
}

/** What a period's matches came to. Those without a result are counted too, by what they are missing
 * (still being analysed, never analysed, no score): the wins and losses then add up to the matches. */
export function tally<T extends { status: MatchStatus }>(
  items: readonly T[],
  resultOf: (item: T) => Result | null,
) {
  const found = { wins: 0, losses: 0, ties: 0, waiting: 0, missing: 0, unscored: 0 };
  for (const item of items) {
    const result = resultOf(item);
    if (result) found[result === "win" ? "wins" : result === "loss" ? "losses" : "ties"] += 1;
    else if (item.status === "ready") found.unscored += 1;
    else if (item.status === "failed" || item.status === "unavailable") found.missing += 1;
    else found.waiting += 1;
  }
  return found;
}

/** The items that open a day, in a list in the order of time: the only rows that write it. */
export function dayStarts<T extends { played_at: string | null }>(
  items: T[],
  timeZone: string,
): Set<T> {
  const day = (item: T | undefined) =>
    item?.played_at ? localDate(item.played_at, timeZone) : undefined;
  return new Set(items.filter((item, i) => i === 0 || day(item) !== day(items[i - 1])));
}

/** A message with a number in it, for a client component: `one` and `other`, with `{count}`. */
export interface PluralLabel {
  one: string;
  other: string;
}

export function pluralLabel(label: PluralLabel, count: number, locale: Locale): string {
  const one = new Intl.PluralRules(locale).select(count) === "one";
  return (one ? label.one : label.other).replace("{count}", String(count));
}
