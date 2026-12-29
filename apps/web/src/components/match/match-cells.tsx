// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The cells that the lists of matches share: the player's (`/matches`) and a team's.
import { CircleSlash, Hourglass, type LucideIcon, TriangleAlert } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { ResultMark } from "@/components/round-mark";
import type { Locale } from "@/i18n/locale";
import type { MatchStatus, Result } from "@/lib/api";
import { cn } from "@/lib/cn";
import { twelveHours } from "@/lib/format";

/** The rows of a list, each over a thin rule. */
export const MATCH_ROW = "border-t border-line-soft first:border-t-0";
/** A row's link: its ground runs a little past the text on both sides. */
export const MATCH_LINK =
  "-mx-2 grid min-h-[2.875rem] items-center gap-x-3 px-2 py-1.5 hover:bg-muted";
/** The column names over the first rows, in line with them. */
export const MATCH_HEADS = "py-2 text-[0.8125rem] text-muted-foreground";

/** The width of the time's column where "12:20 PM" is written, for the heads and the rows alike; the
 * columns give "23:00" its own (`--clock`). */
export const clockRoom = (locale: Locale) =>
  twelveHours(locale) ? "[--clock:4.25rem]" : undefined;

/** The score from our side, with its result: a square and, always beside it, the word where the row
 * has the room, its letter elsewhere. */
export async function ScoreCell({
  result,
  score: [ours, theirs],
  className,
  children,
}: {
  result: Result | null;
  score: readonly [number, number];
  className?: string;
  /** In place of the result, for a match without one. */
  children?: ReactNode;
}) {
  const [results, sessions] = await Promise.all([
    getTranslations("result"),
    getTranslations("sessions"),
  ]);
  return (
    <span className={cn("flex items-center gap-2 tabular-nums", className)}>
      {result && (
        <>
          <ResultMark result={result} />
          <span aria-hidden="true" className="-ml-0.5 w-3 text-sm font-semibold @5xl:hidden">
            {sessions(`resultShort.${result}`)}
          </span>
        </>
      )}
      <span className="font-semibold whitespace-nowrap @4xl:min-w-12">
        {ours}–{theirs}
      </span>
      {result ? <span className="text-sm @max-5xl:sr-only">{results(result)}</span> : children}
    </span>
  );
}

const WAITING: Record<Exclude<MatchStatus, "ready">, LucideIcon> = {
  pending: Hourglass,
  downloading: Hourglass,
  parsing: Hourglass,
  failed: TriangleAlert,
  unavailable: CircleSlash,
};

/** Where a match not (yet) analysed says so, an icon beside the word: waiting, failed, or left out.
 * A failure reads in the text colour. */
export function WaitingCell({
  status,
  className,
  children,
}: {
  status: MatchStatus;
  className?: string;
  children: ReactNode;
}) {
  const Icon = status === "ready" ? null : WAITING[status];
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 text-[0.8125rem]",
        status === "failed" ? "text-foreground" : "text-muted-foreground",
        className,
      )}
    >
      {Icon && <Icon aria-hidden="true" className="size-3.5 shrink-0" />}
      {children}
    </span>
  );
}
