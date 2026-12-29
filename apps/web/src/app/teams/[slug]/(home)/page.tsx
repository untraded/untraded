// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTimeZone, getTranslations } from "next-intl/server";
import { LoadFailed } from "@/components/load-failed";
import { HomeFindings } from "@/components/teams/findings";
import { RosterNames } from "@/components/teams/roster-names";
import { TeamMatchRow } from "@/components/teams/team-match-row";
import { Panel } from "@/components/ui/panel";
import { pickTheme, THEME_COOKIE } from "@/i18n/locale";
import {
  askTeamFindings,
  askTeamOverview,
  getMe,
  getTeam,
  type Team,
  type TeamOverview,
} from "@/lib/api";
import { dayStarts } from "@/lib/format";
import { HOME_DAYS } from "@/lib/team-findings";
import { allows, readsMatches, teamHref, validTeamParam } from "@/lib/teams";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!validTeamParam(slug)) return {};
  const team = await getTeam(slug);
  return team ? { title: team.name } : {};
}

/**
 * A team's home: the first thing to work on before the next match as its first screen, the next
 * ones and what works (`docs/team-findings.md`), each point opening on its rounds; then its latest matches with its
 * record over the last 30 days, from our side, beside the roster in short. Members, roles and invitations are on the members
 * page; every match is on the matches page.
 */
export default async function TeamHome({ params }: Params) {
  const { slug } = await params;
  if (!validTeamParam(slug)) notFound();
  const [me, t] = await Promise.all([getMe(), getTranslations("teams")]);
  if (!me) redirect("/");
  const team = await getTeam(slug);
  if (!team) redirect("/");
  // For a role that reads the matches; the page stands without either.
  const [overview, asked] = readsMatches(team.my_role.permissions)
    ? await Promise.all([
        askTeamOverview(team.slug),
        askTeamFindings(team.slug, { map: null, days: HOME_DAYS, type: "all" }),
      ])
    : [null, null];
  const findings = asked?.data ?? null;
  const here = teamHref(team.slug);
  return (
    <div className="flex flex-col gap-9">
      {findings ? (
        <HomeFindings
          slug={team.slug}
          findings={findings}
          sends={allows(team.my_role.permissions, "matches.upload")}
          above={<h1 className="mb-4 text-xl font-semibold break-words sm:mb-6">{team.name}</h1>}
          map={overview?.data?.recent.find((match) => match.map)?.map ?? null}
          theme={pickTheme((await cookies()).get(THEME_COOKIE)?.value)}
        />
      ) : (
        <div>
          <h1 className="text-2xl font-semibold break-words md:text-[1.75rem]">{team.name}</h1>
          {asked?.failed && <LoadFailed part="teamFindings" href={here} />}
        </div>
      )}
      <div className="grid grid-cols-1 gap-x-14 gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:items-start">
        {overview?.data ? (
          <Recent team={team} overview={overview.data} />
        ) : (
          overview?.failed && (
            <Panel title={t("recent")} flush>
              <LoadFailed part="teamMatches" href={here} />
            </Panel>
          )
        )}
        <Panel
          title={t("roster")}
          aside={
            <Link
              href={teamHref(team.slug, "members")}
              className="underline decoration-muted-foreground underline-offset-3 hover:text-foreground hover:decoration-foreground"
            >
              {t("members")}
            </Link>
          }
        >
          <RosterNames team={team} meSteamId={me.steam_id} />
        </Panel>
      </div>
    </div>
  );
}

/**
 * The team's latest matches, the record of the last 30 days in the band (matches whose side is
 * known), and a link to every match.
 */
async function Recent({ team, overview }: { team: Team; overview: TeamOverview }) {
  const [t, s] = await Promise.all([getTranslations("teams"), getTranslations("sessions")]);
  const [timeZone, store] = await Promise.all([getTimeZone(), cookies()]);
  const theme = pickTheme(store.get(THEME_COOKIE)?.value);
  const days = dayStarts(overview.recent, timeZone);
  const { record } = overview;
  const counted = record.wins + record.losses + record.ties;
  return (
    <Panel
      title={t("recent")}
      aside={
        <span className="tabular-nums">
          {t("recordDays", { days: record.days })}
          {counted > 0 && (
            <>
              {" · "}
              {s("record", { wins: record.wins, losses: record.losses, ties: record.ties })}
            </>
          )}
        </span>
      }
      flush
    >
      {overview.recent.length === 0 ? (
        <p className="max-w-prose py-3 text-muted-foreground">{t("noMatches")}</p>
      ) : (
        <>
          <ul className="@container">
            {overview.recent.map((match) => (
              <TeamMatchRow
                key={match.id}
                slug={team.slug}
                match={match}
                theme={theme}
                newDay={days.has(match)}
              />
            ))}
          </ul>
          <p className="border-t border-line-soft py-2.5 text-sm">
            <Link
              href={teamHref(team.slug, "matches")}
              className="underline decoration-muted-foreground underline-offset-3 hover:decoration-foreground"
            >
              {t("allMatches", { count: overview.matches })}
            </Link>
          </p>
          {counted === 0 && (
            <p className="pb-3 text-xs text-muted-foreground">
              {t("recordNone", { days: record.days })}
            </p>
          )}
        </>
      )}
    </Panel>
  );
}
