// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { CircleCheck, Clock, OctagonX } from "lucide-react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { deleteTeamAsAdmin } from "@/app/admin/actions";
import { AdminHeader } from "@/components/admin/admin-header";
import { CreateTeamForm } from "@/components/admin/create-team-form";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { adminOnlyMetadata } from "@/lib/admin-metadata";
import { getAdminTeams, getMe } from "@/lib/api";
import { cn } from "@/lib/cn";
import { day } from "@/lib/format";

type Params = { searchParams: Promise<{ deleted?: string; delete?: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return adminOnlyMetadata(async () => (await getTranslations("admin"))("teams"));
}

/**
 * The teams, creating one and deleting one: during the beta an admin creates each team and names
 * its owner, who invites the others. While team mode is off on the instance (`UNTRADED_TEAMS`),
 * the page says so instead of offering to create one; the teams listed stay, and may be deleted
 * (all but the public demo's). Anyone who is not an admin gets the 404.
 */
export default async function AdminTeams({ searchParams }: Params) {
  const me = await getMe();
  if (!me) redirect("/");
  if (!me.admin) notFound();
  const [teams, t, teamsT, locale, query] = await Promise.all([
    getAdminTeams(),
    getTranslations("admin"),
    getTranslations("teams"),
    getLocale(),
    searchParams,
  ]);
  const list = teams ?? [];
  // An API older than the setting has no `teams_open`: team mode was always open there.
  const open = me.teams_open !== false;
  const notice = query.deleted === "1" ? "deleted" : query.delete === "failed" ? "failed" : null;
  return (
    <>
      <AdminHeader current="teams">
        <span className="tabular-nums">{t("teamsCount", { count: list.length })}</span>
      </AdminHeader>
      <div className="flex flex-col gap-4">
        {notice && (
          <p
            role={notice === "failed" ? "alert" : "status"}
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-sm",
              notice === "failed"
                ? "border-destructive/40 text-destructive"
                : "border-border bg-card",
            )}
          >
            {notice === "failed" ? (
              <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-win" />
            )}
            {t(notice === "failed" ? "teamDeleteFailed" : "teamDeleted")}
          </p>
        )}
        {open ? (
          <Panel title={t("createTeam")}>
            <CreateTeamForm
              labels={{
                name: t("teamName"),
                slug: t("teamSlug"),
                slugHelp: t("teamSlugHelp"),
                owner: t("teamOwner"),
                ownerHelp: t("teamOwnerHelp"),
                submit: t("create"),
                created: t("teamCreated", { name: "{name}" }),
                errors: {
                  name: t("errorTeamName"),
                  slug_invalid: teamsT("errors.slug_invalid"),
                  slug_taken: teamsT("errors.slug_taken"),
                  owner_format: t("errorSteamId"),
                  owner_unknown: teamsT("errors.owner_unknown"),
                  teams_closed: teamsT("errors.teams_closed"),
                  failed: teamsT("errors.failed"),
                },
              }}
            />
          </Panel>
        ) : (
          <Panel title={t("createTeam")}>
            <p className="flex max-w-prose items-start gap-2 text-sm text-muted-foreground">
              <Clock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {t("teamsClosed")}
            </p>
          </Panel>
        )}
        <Panel
          title={t("teams")}
          aside={<span className="tabular-nums">{t("teamsCount", { count: list.length })}</span>}
          flush
        >
          {list.length === 0 ? (
            <p className="px-3.5 py-3 text-sm text-muted-foreground">{t("noTeams")}</p>
          ) : (
            <ul>
              {list.map((team) => (
                <li
                  key={team.id}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-soft px-3.5 py-2.5 text-sm first:border-t-0"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold break-words">{team.name}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono" translate="no">
                        {team.slug}
                      </span>
                      {" · "}
                      <span className="tabular-nums">
                        {t("teamFacts", {
                          members: team.members,
                          sent: team.sent_matches ?? 0,
                          date: day(team.created_at.slice(0, 10), locale as Locale),
                        })}
                      </span>
                    </p>
                  </div>
                  {team.demo ? (
                    <span
                      title={t("teamDemoHint")}
                      className="rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium"
                    >
                      {t("teamDemo")}
                    </span>
                  ) : (
                    <form action={deleteTeamAsAdmin} className="ml-auto max-w-full">
                      <input type="hidden" name="slug" value={team.slug} />
                      <ConfirmSubmit
                        size="sm"
                        label={t("deleteTeam")}
                        labelFor={t("deleteTeamOf", { name: team.name })}
                        question={t("deleteTeamConfirm", {
                          name: team.name,
                          members: team.members,
                          sent: team.sent_matches ?? 0,
                        })}
                        confirm={t("deleteTeamYes")}
                        cancel={teamsT("cancel")}
                      />
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
