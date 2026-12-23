// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { MapChips } from "@/components/map-chips";
import { ContextBar } from "@/components/ui/context-bar";
import type { SessionReport } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, type Trend, trendClass } from "@/lib/format";

/** A match's page, which a chip of the bar links to. */
const matchHref = (id: string) => `/matches/${encodeURIComponent(id)}`;
/** The `id` of the report's list of the session's matches, which the "+n" of the matches links to. */
export const SESSION_MATCHES_ID = "session-matches";

/**
 * A session report's context bar: the session's record, and its maps with their result and score on
 * one line cut at the last map that fits with a "+n" for the rest (`MapChips`). Nothing the report
 * already says: its name is the heading just below, its key figures have their own panel. A phone
 * gets no bar, so that the priorities start on the first screen: the report's heading gives the
 * record there, and lists the matches further down.
 *
 * The chips link to their match for the mouse. The keyboard and assistive technologies get a list
 * of the same links, out of sight until focused: the focused one then shows over the record and
 * the first chips, so that no chip left on the hidden line takes the focus. From 1280 px the bar
 * holds on one line: with a very large font, the chips are clipped rather than scroll sideways.
 */
export async function SessionContext({ report }: { report: SessionReport }) {
  const [t, results] = await Promise.all([getTranslations("sessions"), getTranslations("result")]);
  const record = { wins: report.wins, losses: report.losses, ties: report.ties };
  const trend: Trend =
    report.wins > report.losses ? "better" : report.losses > report.wins ? "worse" : "same";
  return (
    <ContextBar label={t("context.label")} className="max-sm:hidden">
      <div className="relative flex min-w-min flex-1 items-baseline gap-x-2.5 text-[0.8125rem] xl:min-w-0 xl:overflow-x-clip xl:[overflow-clip-margin:0.5rem]">
        <span className={cn("shrink-0 text-sm font-semibold tabular-nums", trendClass(trend))}>
          <span aria-hidden="true">{t("record", record)}</span>
          <span className="sr-only">{t("recordLong", record)}</span>
        </span>
        {report.maps.length > 0 && (
          <>
            <ul
              aria-label={t("sessionMatches")}
              className="absolute top-1/2 left-0 z-10 w-max -translate-y-1/2"
            >
              {report.maps.map((played) => (
                <li key={played.match_id}>
                  <Link
                    href={matchHref(played.match_id)}
                    className="sr-only focus:not-sr-only focus:inline-block focus:leading-7 focus:rounded-sm focus:bg-card focus:px-2 focus:text-xs focus:ring-1 focus:ring-border"
                  >
                    {played.result && `${results(played.result)}, `}
                    <span translate="no">{mapName(played.map)}</span>
                    {played.my_score !== null &&
                      played.their_score !== null &&
                      `, ${played.my_score}–${played.their_score}`}
                  </Link>
                </li>
              ))}
            </ul>
            <MapChips
              maps={report.maps}
              t={t}
              matchHref={matchHref}
              moreHref={`#${SESSION_MATCHES_ID}`}
            />
          </>
        )}
      </div>
    </ContextBar>
  );
}
