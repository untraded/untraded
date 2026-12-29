// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { MapThumb } from "@/components/map-thumb";
import {
  clockRoom,
  MATCH_HEADS,
  MATCH_LINK,
  MATCH_ROW,
  ScoreCell,
  WaitingCell,
} from "@/components/match/match-cells";
import { modeName } from "@/components/match/mode-name";
import type { Locale, Theme } from "@/i18n/locale";
import type { TeamMatchSummary } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, shortDay, time, weekdayDay } from "@/lib/format";
import { isShared, teamScore } from "@/lib/team-matches";
import { teamMatchHref } from "@/lib/teams";

/** The columns of a row in a wide list (48rem and more, a container query: the team's home lists
 * them in a narrower column): day, time, the map's model and name, score, mode, the team's players.
 * Put the rows and their heads in an `@container`. */
export const TEAM_MATCH_COLUMNS =
  "@3xl:grid-cols-[6.25rem_var(--clock,3rem)_3.75rem_minmax(0,1fr)_6.5rem_4.5rem_minmax(0,1.6fr)] @5xl:grid-cols-[6.25rem_var(--clock,3rem)_3.75rem_minmax(0,1fr)_9rem_4.5rem_minmax(0,2fr)]";

/** The column names, once over the first rows of a wide list. Hidden from screen readers: each row
 * names its parts. */
export async function TeamMatchHeads() {
  const t = await getTranslations("matches");
  const tm = await getTranslations("teamMatches");
  return (
    <div
      aria-hidden="true"
      className={cn(
        MATCH_HEADS,
        "hidden gap-x-3 border-b border-line-soft @3xl:grid",
        TEAM_MATCH_COLUMNS,
        clockRoom((await getLocale()) as Locale),
      )}
    >
      <span className="col-span-2">{t("when")}</span>
      <span className="col-span-2">{t("map")}</span>
      <span>{t("score")}</span>
      <span>{tm("mode")}</span>
      <span>{tm("players")}</span>
    </div>
  );
}

/**
 * One of the team's matches, a link to its page on the team's pages: when, the map and its small
 * model, the score from our side with the result (its square and its word), the mode and the team's
 * players. A member's shared solo match, where the team has no side, shows its score as it stands
 * and says it is shared.
 */
export async function TeamMatchRow({
  slug,
  match,
  theme,
  newDay,
}: {
  slug: string;
  match: TeamMatchSummary;
  theme: Theme;
  /** The first of its day: the only one whose row writes the day in a wide list. */
  newDay: boolean;
}) {
  const t = await getTranslations("teamMatches");
  const m = await getTranslations("match");
  const word = await getTranslations("status");
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const at = match.played_at;
  const clock = time(at, locale, timeZone);
  const score = teamScore(match);
  const players = match.team_players.map((p) => p.name).join(", ");
  return (
    <li className={MATCH_ROW}>
      <Link
        href={teamMatchHref(slug, match.id)}
        className={cn(
          MATCH_LINK,
          "grid-cols-[3.75rem_minmax(0,1fr)_auto] gap-y-0.5",
          TEAM_MATCH_COLUMNS,
          clockRoom(locale),
        )}
      >
        {/* A phone writes the day on every row, without its weekday. */}
        <span className="col-start-2 row-start-2 truncate text-xs text-muted-foreground tabular-nums @3xl:hidden">
          {at ? `${shortDay(at, locale, timeZone)}, ${clock}` : clock}
        </span>
        <span className="hidden text-sm whitespace-nowrap @3xl:block">
          <span className={newDay ? undefined : "sr-only"}>
            {at && weekdayDay(at, locale, timeZone)}
          </span>
        </span>
        <span className="hidden text-sm whitespace-nowrap text-muted-foreground tabular-nums @3xl:block">
          {clock}
        </span>
        <MapThumb
          map={match.map}
          theme={theme}
          className="col-start-1 row-span-2 row-start-1 @3xl:col-start-3 @3xl:row-span-1"
        />
        <span className="col-start-2 row-start-1 truncate font-semibold @3xl:col-start-4">
          {mapName(match.map)}
        </span>
        {score ? (
          <ScoreCell
            result={match.our_result}
            score={score}
            className="col-start-3 row-start-1 justify-end @3xl:col-start-5 @3xl:justify-start"
          >
            {isShared(match) && (
              <span
                title={t("sharedTitle")}
                className="order-first text-xs text-muted-foreground @3xl:order-none"
              >
                {t("shared")}
                <span className="sr-only"> ({t("sharedTitle")})</span>
              </span>
            )}
          </ScoreCell>
        ) : (
          <WaitingCell
            status={match.status}
            className="col-start-3 row-start-1 justify-end @3xl:col-start-5 @3xl:justify-start"
          >
            {word(match.status)}
          </WaitingCell>
        )}
        <span className="col-start-3 row-start-2 text-right text-xs text-muted-foreground @3xl:col-start-6 @3xl:row-start-1 @3xl:text-left @3xl:text-sm @3xl:text-foreground">
          {modeName(m, match.mode)}
        </span>
        {players && (
          <span className="col-span-2 col-start-2 row-start-3 truncate text-xs text-muted-foreground @3xl:col-span-1 @3xl:col-start-7 @3xl:row-start-1 @3xl:text-sm">
            <span className="sr-only">{t("playersLabel")} </span>
            {players}
          </span>
        )}
      </Link>
    </li>
  );
}
