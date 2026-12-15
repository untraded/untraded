// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ArrowRight, MapPin, Repeat } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { PositionRuler } from "@/components/position-ruler";
import type { Locale, Tone } from "@/i18n/locale";
import type { Habit, MatchSummary } from "@/lib/api";
import { mapName, number, placeName, shortDay } from "@/lib/format";
import { evidenceByMatch, habitValue, percentileRuler, percentileText } from "@/lib/habits";
import { roundHref } from "@/lib/match";
import { zoneTrend } from "@/lib/position";

type HabitsT = Awaited<ReturnType<typeof getTranslations<"habits">>>;

/**
 * A habit's sentence in the chosen tone, keyed on its metric (the id of a death spot carries its
 * map, side and zone). `level` says what it is compared with ("at your level"). A metric the site
 * has no sentence for yet gets a plain one.
 */
export function habitSentence(
  t: HabitsT,
  habit: Habit,
  tone: Tone,
  locale: Locale,
  level: string,
): string {
  const args = {
    value: habitValue(habit.value, habit.unit, locale),
    median: habitValue(habit.median, habit.unit, locale),
    level,
    cases: number(habit.cases, locale),
    rounds: number(habit.rounds, locale),
    map: mapName(habit.map),
    side: (habit.side ?? "").toUpperCase(),
    zone: placeName(habit.zone, (site) => t("bombsite", { site })),
  };
  const key = `rules.${habit.metric_id}.${tone}`;
  return t.has(key) ? t(key, args) : t(`fallback.${tone}`, args);
}

/** The short name of a habit's metric, for the list of what could not be measured. */
export function habitLabel(t: HabitsT, metricId: string): string {
  const key = `rules.${metricId}.label`;
  return t.has(key) ? t(key) : metricId;
}

/**
 * One habit on the habits page: its sentence and what it touches, then its value against the
 * band's median with the ruler and percentile when the band can place players (or why not), and
 * the rounds that show it, each opening in the 2D viewer.
 */
export async function HabitItem({
  habit,
  tone,
  locale,
  timeZone,
  level,
  days,
  matches,
}: {
  habit: Habit;
  tone: Tone;
  locale: Locale;
  timeZone: string;
  /** "at your level" or "at the level above". */
  level: string;
  days: number;
  /** The player's recent matches, to name the evidence's map and day. */
  matches: Map<string, MatchSummary>;
}) {
  const t = await getTranslations("habits");
  const position = habit.family === "positions";
  const ruler = position ? null : percentileRuler(habit.percentile);
  const groups = evidenceByMatch(habit.evidence);
  return (
    <li className="flex flex-col gap-3 px-4 py-4 sm:px-5">
      <div className="flex flex-col gap-1">
        <p className="text-base leading-snug font-semibold text-pretty sm:text-[1.0625rem]">
          {habitSentence(t, habit, tone, locale, level)}
        </p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-muted-foreground">
          {position && habit.map && (
            <span className="inline-flex items-center gap-1 font-medium text-foreground">
              <MapPin aria-hidden="true" className="size-3.5" />
              {t("spot", {
                map: mapName(habit.map),
                side: (habit.side ?? "").toUpperCase(),
                zone: placeName(habit.zone, (site) => t("bombsite", { site })),
              })}
            </span>
          )}
          <span>{t("concerned", { rounds: habit.rounds, days })}</span>
        </p>
      </div>

      {position ? (
        <p className="text-[0.8125rem] text-muted-foreground">{t("ownOnly")}</p>
      ) : (
        <div className="flex flex-col gap-1.5 rounded-md border border-line-soft px-3 py-2.5">
          <p className="text-sm tabular-nums">
            {t("versus", {
              value: habitValue(habit.value, habit.unit, locale),
              median: habitValue(habit.median, habit.unit, locale),
              level,
            })}
          </p>
          {ruler && habit.percentile !== null ? (
            <>
              <div className="max-w-md">
                <PositionRuler
                  position={ruler}
                  tone={zoneTrend(ruler.zone)}
                  label={t("rulerLabel", { percentile: percentileText(ruler.percentile), level })}
                />
              </div>
              <p className="text-[0.8125rem] text-muted-foreground">
                {t("percentile", { percentile: percentileText(ruler.percentile), level })}
              </p>
            </>
          ) : (
            <p className="text-[0.8125rem] text-muted-foreground">{t("unplaced", { level })}</p>
          )}
        </div>
      )}

      {groups.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[0.8125rem] font-medium text-muted-foreground">{t("evidence")}</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-2">
            {groups.map(({ matchId, rounds }) => {
              const match = matches.get(matchId);
              const map = match ? mapName(match.map) : null;
              const date = match?.played_at ? shortDay(match.played_at, locale, timeZone) : null;
              return (
                <li key={matchId} className="flex flex-wrap items-center gap-1.5">
                  {map && date && (
                    <span className="text-[0.8125rem] text-muted-foreground">
                      {t("evidenceMatch", { map, date })}
                    </span>
                  )}
                  {rounds.map((round) => (
                    <Link
                      key={round}
                      href={roundHref(matchId, round)}
                      className="inline-flex h-7 min-w-9 items-center justify-center rounded-sm border border-border px-2 text-[0.8125rem] font-medium tabular-nums hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {/* The visible "R12" starts the link's name (voice control), the rest is read
                          after it. */}
                      {t("evidenceRound", { round })}
                      <span className="sr-only">
                        {", "}
                        {map && date
                          ? t("evidenceLabel", { round, map, date })
                          : t("evidenceLabelBare", { round })}
                      </span>
                    </Link>
                  ))}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </li>
  );
}

/**
 * The session report's reminder of the player's costliest habit over 30 days, above the
 * priorities: not a priority of the session, a pointer to the habits page.
 */
export async function HabitBanner({
  habit,
  tone,
  locale,
}: {
  habit: Habit;
  tone: Tone;
  locale: Locale;
}) {
  const t = await getTranslations("habits");
  return (
    <aside
      aria-labelledby="top-habit"
      className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3.5 py-3 sm:flex-row sm:items-center sm:gap-4"
    >
      <Repeat
        aria-hidden="true"
        className="hidden size-4 shrink-0 text-muted-foreground sm:block"
      />
      <div className="min-w-0 flex-1">
        <p id="top-habit" className="text-[0.8125rem] text-muted-foreground">
          {t("banner.label")}
        </p>
        <p className="leading-snug font-semibold text-pretty">
          {habitSentence(t, habit, tone, locale, t("atThis"))}
        </p>
      </div>
      <Link
        href="/habits"
        className="inline-flex shrink-0 items-center gap-1 text-sm font-medium underline decoration-dotted underline-offset-4 hover:text-foreground"
      >
        {t("banner.link")}
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </Link>
    </aside>
  );
}
