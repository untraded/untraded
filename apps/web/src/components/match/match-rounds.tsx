// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Halves, halvesOf, ROUND_PLACE, RoundLegend, RoundMark } from "@/components/round-mark";
import { Panel } from "@/components/ui/panel";
import type { MatchDetail, Round } from "@/lib/api";
import { type FlaggedMoment, momentHref, roundHref } from "@/lib/match";

/**
 * Every round of the match, each a link to the 2D viewer: full or empty = won or lost, tall = flagged by
 * a priority (`RoundMark`), the side played beside each half. One row per half on a phone, the whole
 * match on one row on wider screens.
 */
export async function MatchRounds({
  match,
  flagged,
  ours = "player",
  team = null,
}: {
  match: MatchDetail;
  /** Rounds to review (any priority), with the moment the viewer opens on. */
  flagged: Map<number, FlaggedMoment>;
  /** Whose side `my_team` is: the player's, or the team's on its pages (no round to review). */
  ours?: "player" | "team";
  /** The team's slug on its pages: each round then opens the team's viewer, in its space. */
  team?: string | null;
}) {
  const [t, advice] = await Promise.all([getTranslations("match"), getTranslations("advice")]);
  const reasons = (await getTranslations("viewer")).raw("reasons") as Record<string, string>;
  const me = match.my_team;
  const side = (round: Round) => (me ? (round.ct_team === me ? "CT" : "T") : null);

  const halves = halvesOf(match.rounds, (round) => ({
    side: round.ct_team,
    overtime: round.is_overtime,
  }));

  const cell = (round: Round) => {
    const played = side(round);
    const won = me && round.winner_team ? round.winner_team === me : null;
    const result = t(won === null ? "unknown" : won ? "won" : "lost");
    const moment = flagged.get(round.round);
    const label =
      moment === undefined
        ? t("roundLink", {
            round: round.round,
            side: played ?? "",
            result,
            reason: reasons[round.reason] ?? round.reason,
          })
        : t("roundLinkFlagged", { round: round.round, side: played ?? "", result });
    return (
      <Link
        key={round.round}
        href={
          moment === undefined
            ? roundHref(match.id, round.round, { team })
            : momentHref(match.id, round.round, moment)
        }
        aria-label={label}
        title={label}
        className="group/round min-w-0 focus-visible:z-10"
      >
        <span className={ROUND_PLACE}>
          <RoundMark won={won} review={moment === undefined ? undefined : round.round} />
        </span>
        {/* A round to review has its number in its mark. */}
        <span className="round-number">{moment === undefined && round.round}</span>
      </Link>
    );
  };

  return (
    <Panel
      title={t("rounds")}
      // A team with no side in the match (a shared solo match): no round won or lost.
      aside={
        me && (
          <RoundLegend
            lost={advice("strip.lost")}
            won={advice("strip.won")}
            review={ours === "player" ? advice("strip.review") : undefined}
          />
        )
      }
      bodyClassName="flex flex-col gap-2.5"
    >
      <Halves
        halves={halves.map((half) => ({
          key: half[0]?.round ?? 0,
          side: half[0] ? side(half[0]) : null,
          count: half.length,
          rounds: half.map(cell),
        }))}
      />
      <p className="text-sm text-muted-foreground">{t("roundsHint")}</p>
    </Panel>
  );
}
