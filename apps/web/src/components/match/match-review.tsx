// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LoadFailed } from "@/components/load-failed";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { MatchDetail } from "@/lib/api";
import { cn } from "@/lib/cn";
import { HIT } from "@/lib/hit";
import { momentHref, type PriorityInMatch, sideOf, wonRound } from "@/lib/match";

/**
 * What to review in this match, beside the figures: the priorities of the match's session that
 * flag rounds of it, each with its name, how many of its rounds are here (and how many were lost)
 * and a button to the 2D viewer on its first moment in the match. Only the first button is the
 * yellow action; the other flagged rounds are framed in the rounds strip below. Without a
 * session, or without a priority touching the match, says so.
 */
export async function MatchReview({
  match,
  priorities,
  session,
  failed,
}: {
  match: MatchDetail;
  priorities: PriorityInMatch[];
  /** The report the priorities come from; `null` when the match is in no session yet. `lacks`: why
   * the session has no priorities yet, FACEIT's answer (`level`) or earlier matches to compare
   * with; `null` when it was compared, or has priorities all the same. */
  session: { id: string; day: string; lacks: "level" | "matches" | null } | null;
  /** The page's address when the API failed to say: it is then a failure, not an absence. */
  failed?: string;
}) {
  const t = await getTranslations("match");
  const a = await getTranslations("advice");
  return (
    <Panel
      title={t("review.title")}
      aside={
        session && (
          <Link
            href={`/sessions/${encodeURIComponent(session.id)}`}
            className={cn("text-link underline underline-offset-3", HIT)}
          >
            {t("report", { date: session.day })}
          </Link>
        )
      }
      flush
    >
      {failed ? (
        <LoadFailed part="review" href={failed} />
      ) : priorities.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          {session?.lacks === "level"
            ? a("levelPending")
            : t(session ? (session.lacks ? "noPriorityYet" : "noPriority") : "noSession")}
        </p>
      ) : (
        <>
          <ol>
            {priorities.map(({ advice, rounds }, i) => {
              const key = `rules.${advice.rule_id}.label`;
              const name = a.has(key) ? a(key) : advice.rule_id;
              const lost = rounds.filter((r) => wonRound(match, r.round) === false).length;
              const first = rounds[0];
              const won = first ? wonRound(match, first.round) : null;
              const side = first ? sideOf(match, first.round) : null;
              const button =
                first && t("review.button", { round: first.round, count: rounds.length });
              return (
                <li
                  key={advice.id}
                  className="flex flex-col items-start gap-1.5 border-t border-line-soft py-2.5 first:border-t-0"
                >
                  <h3 className="flex items-baseline gap-2.5 font-semibold">
                    <span className="font-heading text-lg leading-snug text-muted-foreground tabular-nums">
                      {advice.priority}
                    </span>
                    {name}
                  </h3>
                  <span className="text-sm text-muted-foreground">
                    {t("inMatch", { rounds: rounds.length, lost })}
                  </span>
                  {first && button && (
                    <Link
                      href={momentHref(match.id, first.round, { ...first, rule: advice.rule_id })}
                      // Two priorities may open the same round, each on its own moment: the name says
                      // which, after the words on the button.
                      aria-label={t(side ? "review.label" : "review.labelNoSide", {
                        button,
                        name,
                        side: side ?? "",
                        result: t(won === null ? "unknown" : won ? "won" : "lost"),
                      })}
                      className={cn(
                        buttonVariants({ variant: i === 0 ? "default" : "outline", size: "sm" }),
                        "mt-0.5",
                      )}
                    >
                      {button}
                    </Link>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="border-t border-line-soft py-2 text-sm text-muted-foreground">
            {t("review.hint")}
          </p>
        </>
      )}
    </Panel>
  );
}
