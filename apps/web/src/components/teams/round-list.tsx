// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronRight, MessageSquare } from "lucide-react";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/locale";
import type { TeamRound } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, shortDay } from "@/lib/format";
import { roundHref } from "@/lib/match";
import { roundKey } from "@/lib/team-rounds";

/** The columns of a wide list (56rem and more, a container query): result, match, round and score,
 * side, buys, first kill, plant, how it ended, tags and comments, chevron. */
const COLUMNS =
  "@4xl:grid-cols-[1.25rem_minmax(8.5rem,1.2fr)_5.5rem_2rem_minmax(9.25rem,0.9fr)_4.5rem_6.5rem_minmax(6rem,0.9fr)_minmax(2.25rem,1.1fr)_1rem] @4xl:items-center @4xl:gap-x-3";
const TICK = "w-10 shrink-0";

/** The column names of a wide list (hidden from screen readers: each row names its parts). */
export async function RoundHeads({ select }: { select: boolean }) {
  const t = await getTranslations("teamRounds");
  return (
    <div
      aria-hidden="true"
      className="hidden border-b border-line-soft py-1.5 text-xs font-medium text-muted-foreground @4xl:flex"
    >
      {select && <span className={TICK} />}
      <div className={cn("grid flex-1 pr-4", select ? "" : "pl-4", COLUMNS)}>
        <span />
        <span>{t("match")}</span>
        <span>{t("round")}</span>
        <span>{t("sideShort")}</span>
        <span>{t("buys")}</span>
        <span>{t("openingShort")}</span>
        <span>{t("plant")}</span>
        <span>{t("end")}</span>
        <span>{t("tags")}</span>
        <span />
      </div>
    </div>
  );
}

/**
 * One round, a link to it in the team's 2D viewer: its match, its number with the score as it
 * started, our side, the two buys (ours first), whose first kill, the plant with the players alive
 * then, and how it ended. The result is a letter and its word, never the colour alone. With
 * `select`, a box beside the link ticks the round for a playlist.
 */
export async function RoundRow({
  slug,
  round: r,
  select,
}: {
  slug: string;
  round: TeamRound;
  select: boolean;
}) {
  const [t, stats, viewer, results, s, locale, timeZone] = await Promise.all([
    getTranslations("teamRounds"),
    getTranslations("teamStats"),
    getTranslations("viewer"),
    getTranslations("result"),
    getTranslations("sessions"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const map = mapName(r.map);
  const score =
    r.match_score_us !== null && r.match_score_them !== null
      ? `${r.match_score_us} – ${r.match_score_them}`
      : null;
  const date = shortDay(r.played_at, locale, timeZone);
  const result = r.won ? "win" : "loss";
  const reason = `reasons.${r.reason}`;
  const buys = (names: "buys" | "buysShort") =>
    t.rich("buyPair", {
      ours: stats(`${names}.${r.buy}`),
      theirs: stats(`${names}.${r.enemy_buy}`),
      dim: (chunks) => <span className="text-muted-foreground">{chunks}</span>,
    });
  const extra = r.tags.length > 0 || r.comments > 0;
  return (
    <li className="flex border-t border-line-soft first:border-t-0 has-[input:checked]:bg-highlight-soft">
      {select && (
        <label
          className={cn(TICK, "grid cursor-pointer place-items-center self-stretch hover:bg-muted")}
        >
          <input
            type="checkbox"
            name="rounds"
            value={roundKey(r)}
            className="size-4 accent-highlight"
          />
          <span className="sr-only">
            {t("selectRound", { round: r.round, where: `${map}, ${date}` })}
          </span>
        </label>
      )}
      <Link
        href={roundHref(r.match_id, r.round, { team: slug })}
        // Fifty rows a page: a replay is only fetched once asked for.
        prefetch={false}
        className={cn(
          "grid min-w-0 flex-1 grid-cols-[1.25rem_minmax(0,1fr)_auto_1rem] items-center gap-x-2.5 gap-y-1 py-2 pr-3.5 text-sm hover:bg-muted @4xl:py-1.5 @4xl:pr-4",
          select ? "" : "pl-3.5 @4xl:pl-4",
          COLUMNS,
        )}
      >
        <span
          className={cn(
            "grid size-5 place-items-center rounded-[3px] text-[0.6875rem] font-semibold",
            r.won ? "bg-win/15" : "bg-loss/15",
          )}
        >
          <span aria-hidden="true">{s(`resultShort.${result}`)}</span>
          <span className="sr-only">{results(result)}, </span>
        </span>
        <span className="min-w-0 truncate">
          <span className="font-semibold">{map}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {score && ` ${score}`} · {date}
          </span>
        </span>
        <span className="text-right whitespace-nowrap tabular-nums @4xl:text-left">
          <span className="sr-only">, {t("roundName", { round: r.round })}, </span>
          <span aria-hidden="true" className="font-semibold">
            R{r.round}
          </span>{" "}
          <span className="text-xs text-muted-foreground">
            <span className="sr-only">{t("scoreAtStart")} </span>
            {r.score_us}–{r.score_them}
          </span>
        </span>
        {/* On a phone: a second line of facts under the match. */}
        <span className="col-span-2 col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs @4xl:contents @4xl:text-sm">
          <span className="font-medium @4xl:text-[0.8125rem]">
            <span className="sr-only">, {t("side")} </span>
            {r.side}
          </span>
          <span className="@4xl:text-[0.8125rem]">
            <span className="sr-only">, {t("buys")} </span>
            {/* In full on a phone and for screen readers; the column takes the short names, which
                fit it whole. */}
            <span className="@4xl:sr-only">{buys("buys")}</span>
            <span aria-hidden="true" className="whitespace-nowrap @max-4xl:hidden">
              {buys("buysShort")}
            </span>
          </span>
          <span className={cn("@4xl:text-[0.8125rem]", !r.opening && "@max-4xl:hidden")}>
            <span className={cn(r.opening && "@4xl:sr-only")}>
              {r.opening ? `${t("opening")} ` : <span aria-hidden="true">–</span>}
            </span>
            {r.opening && t(`openings.${r.opening}`)}
          </span>
          <span
            className={cn(
              "tabular-nums @4xl:text-[0.8125rem]",
              r.plant === "none" && "text-muted-foreground @max-4xl:hidden",
            )}
          >
            {r.plant === "none" ? (
              <>
                <span aria-hidden="true">–</span>
                <span className="sr-only">, {stats("site.none")}</span>
              </>
            ) : (
              <>
                <span className="sr-only">, {t("plant")} </span>
                {stats(`site.${r.plant}`)}
                {r.us !== null && r.them !== null && (
                  <>
                    <span aria-hidden="true" className="font-semibold">
                      {" "}
                      {r.us}v{r.them}
                    </span>
                    <span className="sr-only">
                      {" "}
                      {stats("situation", { us: r.us, them: r.them })}
                    </span>
                  </>
                )}
              </>
            )}
          </span>
          <span className="text-muted-foreground @4xl:truncate @4xl:text-xs">
            <span className="sr-only">, </span>
            {viewer.has(reason) ? viewer(reason) : r.reason}
          </span>
        </span>
        <span
          className={cn(
            "col-span-2 col-start-2 row-start-3 flex min-w-0 flex-wrap items-center gap-1 text-xs @4xl:col-span-1 @4xl:col-start-9 @4xl:row-start-1 @4xl:flex-nowrap @4xl:overflow-hidden",
            !extra && "@max-4xl:hidden",
          )}
        >
          {r.comments > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">
              <MessageSquare aria-hidden="true" className="size-3.5" />
              <span aria-hidden="true">{r.comments}</span>
              <span className="sr-only">, {t("comments", { count: r.comments })}</span>
            </span>
          )}
          {r.tags.map((tag) => (
            <span
              key={tag}
              title={tag}
              className="max-w-40 truncate rounded-sm border border-border px-1.5"
            >
              {tag}
            </span>
          ))}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="col-start-4 row-span-2 row-start-1 size-4 text-muted-foreground @4xl:col-start-10 @4xl:row-span-1"
        />
      </Link>
    </li>
  );
}
