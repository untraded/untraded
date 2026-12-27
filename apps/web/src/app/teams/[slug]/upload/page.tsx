// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { addressLabels } from "@/components/teams/address-labels";
import { CopyLink } from "@/components/teams/copy-link";
import { Panel } from "@/components/ui/panel";
import { DemoUploadNote } from "@/components/upload/demo-note";
import { RefreshWhile } from "@/components/upload/refresh-while";
import { UploadForm } from "@/components/upload/upload-form";
import { uploadLabels } from "@/components/upload/upload-labels";
import { UploadRow } from "@/components/upload/upload-row";
import type { Locale } from "@/i18n/locale";
import { getMe, getTeam, getTeamUploads } from "@/lib/api";
import { bytes } from "@/lib/format";
import { allows, teamHref, validTeamParam } from "@/lib/teams";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!validTeamParam(slug)) return {};
  const [team, t] = await Promise.all([getTeam(slug), getTranslations("teamUpload")]);
  return team ? { title: `${t("title")} · ${team.name}` } : {};
}

/**
 * Sending a match for the team (E4): a scrim, or an official FACEIT or ESEA match, which counts
 * for the team alone. Members who may send (`matches.upload`) get the form; every member who reads
 * the team's matches gets the history, with who sent each demo. Why a demo would be refused is
 * said before sending, the roster rule above all: 3 players of the roster on one side.
 */
export default async function TeamUploadPage({ params }: Params) {
  const { slug } = await params;
  if (!validTeamParam(slug)) notFound();
  const me = await getMe();
  if (!me) redirect("/");
  const team = await getTeam(slug);
  if (!team) redirect("/");
  // The history needs `matches.read` (the API answers 403 without it): a role made without it
  // finds no page here, as the rail shows it no link.
  if (!allows(team.my_role.permissions, "matches.read")) notFound();
  const list = await getTeamUploads(slug);
  if (!list) redirect("/");
  const [t, solo, teams] = await Promise.all([
    getTranslations("teamUpload"),
    getTranslations("upload"),
    getTranslations("teams"),
  ]);
  const locale = (await getLocale()) as Locale;
  const max = bytes(list.max_bytes, locale);
  const labels = await uploadLabels(max, true);
  const refusal = me.demo ? null : list.refusal;
  // Whose agreement the roster rule waits for, and how many gave it, when the member may know
  // (`TeamMember.agreed`).
  const roster = team.members.filter((m) => m.roster);
  const missing = roster.filter((m) => m.agreed === false).map((m) => m.display_name);
  const agreed = roster.filter((m) => m.agreed === true).length;
  const processing = list.items.some((item) => item.state === "processing");
  const matchHref = (id: string) => `${teamHref(team.slug)}/matches/${encodeURIComponent(id)}`;
  // A refusal the team owns (its roster, its limits, the member's role), else the player's.
  const refusalText = (key: string, part: "title" | "text") =>
    t.has(`refusals.${key}.${part}`)
      ? t(`refusals.${key}.${part}`)
      : solo(`refusals.${key}.${part}`);

  return (
    <section className="flex max-w-3xl flex-col gap-3.5">
      <header className="mb-2 flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
        <p className="max-w-prose text-sm text-muted-foreground">{t("lead")}</p>
      </header>

      {refusal && refusal !== "forbidden" && (
        // Said before the form, which it disables: a status, so it is read when the page opens.
        <div role="status">
          <Panel
            title={
              refusal === "roster_not_agreed" && missing.length > 0 && agreed < 3
                ? agreed === 0
                  ? t("refusals.roster_not_agreed.titleNone")
                  : t("refusals.roster_not_agreed.titleCount", { count: agreed })
                : refusalText(refusal, "title")
            }
            className="border-l-[3px] border-l-loss"
          >
            <p className="text-sm text-muted-foreground">
              {refusalText(refusal, "text")}{" "}
              {refusal === "consent" && (
                <Link href="/settings" className="text-link underline underline-offset-3">
                  {solo("openSettings")}
                </Link>
              )}
              {(refusal === "not_enough_roster" || refusal === "roster_not_agreed") && (
                <Link
                  href={teamHref(team.slug, "members")}
                  className="text-link underline underline-offset-3"
                >
                  {t(refusal === "roster_not_agreed" ? "openMembers" : "openRoster")}
                </Link>
              )}
            </p>
            {refusal === "roster_not_agreed" && missing.length > 0 && (
              <div className="mt-1.5 flex flex-col gap-1.5 text-sm">
                <p className="font-medium break-words">
                  {t("refusals.roster_not_agreed.missing", {
                    names: new Intl.ListFormat(locale).format(missing),
                  })}
                </p>
                <p className="text-muted-foreground">{t("refusals.roster_not_agreed.todo")}</p>
                <CopyLink path={teamHref(team.slug)} labels={addressLabels(teams)} />
              </div>
            )}
          </Panel>
        </div>
      )}

      {/* The read-only demo: the form as a member has it, disabled, with why. */}
      {me.demo && <DemoUploadNote team />}

      {refusal === "forbidden" ? (
        // A role that may not send reads the history only: no form to try.
        <p className="max-w-prose text-sm text-muted-foreground">{t("readOnly")}</p>
      ) : (
        <Panel title={solo("file")} aside={t("rule")}>
          <UploadForm
            team={team.slug}
            maxBytes={list.max_bytes}
            left={me.demo ? null : (list.left ?? null)}
            // Too many analyses under way: the files chosen wait for one to end.
            disabled={me.demo || (refusal !== null && refusal !== "busy")}
            locale={locale}
            labels={labels}
          />
        </Panel>
      )}

      <Panel title={t("history")} aside={solo("historyHint")} flush>
        {list.items.length === 0 ? (
          <p className="px-3.5 py-3 text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul>
            {list.items.map((item) => (
              <UploadRow
                key={item.upload_id}
                item={item}
                matchHref={matchHref(item.match_id)}
                team
              />
            ))}
          </ul>
        )}
      </Panel>
      <RefreshWhile active={processing} />
    </section>
  );
}
