// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { MetricLink } from "@/components/term";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { MatchDetail } from "@/lib/api";
import { cn } from "@/lib/cn";
import { number } from "@/lib/format";

/** One team of the match, compact (K–D, ADR, rating), best rating first, the player's row marked
 * (and on a team's pages, the team's members). */
export async function TeamTable({
  match,
  team,
  me,
  locale,
  ours = "player",
  members,
}: {
  match: MatchDetail;
  team: "A" | "B";
  /** The signed-in player's SteamID. */
  me: string;
  locale: Locale;
  /** Whose side `my_team` is: the player's ("your team"), or the team's on its pages ("our
   * team"). */
  ours?: "player" | "team";
  /** On a team's pages, the SteamIDs of its members (now, or on its roster on the match's date):
   * their rows say so. */
  members?: ReadonlySet<string>;
}) {
  const t = await getTranslations("match");
  const tm = members ? await getTranslations("teamMatches") : null;
  const m = await getTranslations("matches");
  const players = match.players
    .filter((p) => p.team === team)
    .sort(
      (x, y) => (y.line.untraded ?? y.line.level ?? -1) - (x.line.untraded ?? x.line.level ?? -1),
    );
  const fallback = match.my_team
    ? t(team !== match.my_team ? "opponents" : ours === "team" ? "ourTeam" : "yourTeam")
    : t(team === "A" ? "teamA" : "teamB");
  const name = (team === "A" ? match.team_a_name : match.team_b_name) ?? fallback;
  const score = team === "A" ? match.score_a : match.score_b;
  return (
    <Panel
      title={
        <>
          {name}{" "}
          <span className="text-[0.8125rem] font-normal text-muted-foreground">
            {t(team === "A" ? "startedCt" : "startedT")}
          </span>
        </>
      }
      aside={
        <span className="text-base font-semibold text-foreground tabular-nums">
          <span className="sr-only">{t("teamScore")} </span>
          {score ?? "–"}
        </span>
      }
      flush
      // Room on both sides for the player's row, whose ground runs a little past the text.
      bodyClassName="-mx-2 overflow-x-auto"
    >
      <table className="w-full text-sm tabular-nums">
        <thead className="text-[0.8125rem] text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1.5 text-left font-medium">
              {t("player")}
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              <MetricLink id="base.kd_diff" name={m("kd")} />
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              <MetricLink id="base.adr" name={m("adr")} />
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              <MetricLink id="rating.untraded" name={m("urating")} short={m("uratingShort")} />
            </th>
            <th scope="col" className="px-2 py-1.5 text-right font-medium">
              <MetricLink id="rating.untraded_level" name={m("level")} />
            </th>
          </tr>
        </thead>
        <tbody>
          {players.map((player) => {
            const mine = player.steam_id === me;
            return (
              <tr
                key={player.steam_id}
                className={cn("border-t border-line-soft", mine && "bg-muted font-semibold")}
              >
                <th
                  scope="row"
                  className={cn(
                    "max-w-40 truncate px-2 py-1.5 text-left",
                    mine ? "font-semibold" : "font-normal",
                  )}
                >
                  {player.name}
                  {/* A real space, so the page's text reads "name you", not "nameyou". */}
                  {mine && " "}
                  {mine && (
                    <span className="ml-0.5 text-[0.8125rem] font-medium text-muted-foreground">
                      {t("you")}
                    </span>
                  )}
                  {tm && members?.has(player.steam_id) && (
                    <>
                      {" "}
                      <span
                        title={tm("memberTitle")}
                        className="ml-0.5 text-[0.8125rem] font-medium text-muted-foreground"
                      >
                        {tm("member")}
                      </span>
                    </>
                  )}
                </th>
                <td className="px-2 py-1.5 text-right">
                  {number(player.line.kills, locale)}–{number(player.line.deaths, locale)}
                </td>
                <td className="px-2 py-1.5 text-right">{number(player.line.adr, locale)}</td>
                <td className="px-2 py-1.5 text-right font-semibold">
                  {number(player.line.untraded, locale, 2)}
                </td>
                <td className="px-2 py-1.5 text-right text-muted-foreground">
                  {number(player.line.level, locale, 2)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}
