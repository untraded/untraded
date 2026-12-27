// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Hourglass } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { Team } from "@/lib/api";
import { teamHref } from "@/lib/teams";

/** The roster in short, read only: the starters' names, then the stand-ins'. Roles and invitations
 * are on the members page. */
export async function RosterNames({ team, meSteamId }: { team: Team; meSteamId: string }) {
  const [t, locale] = await Promise.all([getTranslations("teams"), getLocale()]);
  const groups = [
    { key: "starters", members: team.members.filter((m) => m.roster === "starter") },
    { key: "standins", members: team.members.filter((m) => m.roster === "standin") },
  ] as const;
  if (groups.every((g) => g.members.length === 0)) {
    return <p className="text-sm text-muted-foreground">{t("rosterEmpty")}</p>;
  }
  // Named to who manages the members or the roster only (`TeamMember.agreed`).
  const waiting = team.members.filter((m) => m.roster && m.agreed === false);
  return (
    <div className="flex flex-col gap-2.5">
      {groups.map(
        (group) =>
          group.members.length > 0 && (
            <section key={group.key} aria-labelledby={`roster-${group.key}`}>
              <h3
                id={`roster-${group.key}`}
                className="text-xs font-semibold text-muted-foreground"
              >
                {t(group.key)}{" "}
                <span className="font-normal tabular-nums">{group.members.length}</span>
              </h3>
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {group.members.map((m) => (
                  <li key={m.user_id} className="max-w-full min-w-0 truncate font-medium">
                    {m.display_name}
                    {m.steam_id === meSteamId && (
                      <span className="ml-1 font-normal text-muted-foreground">({t("you")})</span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ),
      )}
      <p className="text-xs text-muted-foreground">{t("rosterLead")}</p>
      {waiting.length > 0 && (
        <p className="flex items-start gap-1.5 border-t border-line-soft pt-2.5 text-[0.8125rem]">
          <Hourglass
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 break-words">
            {t("pending.roster", {
              names: new Intl.ListFormat(locale).format(waiting.map((m) => m.display_name)),
              count: waiting.length,
            })}{" "}
            <Link
              href={teamHref(team.slug, "members")}
              className="text-link underline underline-offset-3"
            >
              {t("pending.openMembers")}
            </Link>
          </span>
        </p>
      )}
    </div>
  );
}
