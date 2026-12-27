// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { agreeToTeam, deleteTeam, leaveTeam } from "@/app/teams/actions";
import { ConfirmSubmit } from "@/components/confirm-submit";
import {
  AgreeForm,
  AgreementText,
  knowsAgreement,
  UnknownAgreement,
} from "@/components/teams/agreement";
import { roleLabel } from "@/components/teams/role-label";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { getMe, getTeamAgreement } from "@/lib/api";
import { cn } from "@/lib/cn";
import { onboardingStep } from "@/lib/onboarding";
import { teamHref, validTeamParam } from "@/lib/teams";

type Params = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ error?: string; leave?: string; delete?: string }>;
};

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!validTeamParam(slug)) return {};
  const [asked, t] = await Promise.all([getTeamAgreement(slug), getTranslations("teamAgreement")]);
  return asked ? { title: `${t("title")} · ${asked.team_name}` } : {};
}

/** Said next to the box. */
const TEXT_ERRORS = ["agree", "version", "read_only"] as const;

/**
 * A team that waits for its member's agreement: the text, the box, and the ways out, which take no
 * agreement: leaving and, for the owner, deleting the team. Every page of the team leads here
 * until they answer (`agreementAsked`): the owner at their first visit, a member from before the
 * agreement existed, anyone once the text changed. Refusing changes nothing to their own account.
 * Without a current consent to the analysis, that one comes first: a link to it stands in place of
 * the text and the box, and the ways out stay.
 */
export default async function TeamAgreementPage({ params, searchParams }: Params) {
  const { slug } = await params;
  if (!validTeamParam(slug)) notFound();
  const [me, query, t, teams] = await Promise.all([
    getMe(),
    searchParams,
    getTranslations("teamAgreement"),
    getTranslations("teams"),
  ]);
  if (!me) redirect("/");
  const asked = await getTeamAgreement(slug);
  if (!asked) redirect("/");
  if (!asked.required) redirect(teamHref(slug));
  const team = asked.team_name;
  const version = asked.text_version;
  const known = await knowsAgreement(version);
  const consentFirst = onboardingStep(me) === "consent";
  const textError = TEXT_ERRORS.find((e) => e === query.error);
  const agreeError = query.error ? (textError ?? "failed") : null;
  const leaveError = query.leave ? (query.leave === "last_owner" ? "last_owner" : "failed") : null;
  return (
    <section className="flex max-w-2xl flex-col gap-4">
      <header className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold break-words md:text-[1.75rem]">{t("title")}</h1>
        <p className="text-sm">
          <span className="font-semibold break-words">{team}</span>
          {" · "}
          {teams("join.roleLine", { role: roleLabel(teams, asked.role) })}
        </p>
        {!consentFirst && (
          <p className="max-w-prose text-[0.9375rem] text-muted-foreground">
            {asked.agreed_version
              ? t("renew", { old: asked.agreed_version, team })
              : t("open", { team })}
          </p>
        )}
      </header>
      {consentFirst ? (
        <Panel title={t("decide")} bodyClassName="flex flex-col items-start gap-2.5">
          <p className="max-w-prose text-sm text-muted-foreground">{t("consentFirst", { team })}</p>
          <Link href="/welcome" className={cn(buttonVariants(), "w-fit")}>
            {teams("join.consentButton")}
          </Link>
        </Panel>
      ) : known ? (
        <>
          <AgreementText version={version} team={team} />
          <div id="answer" className="scroll-mt-16">
            <Panel title={t("decide")} bodyClassName="sm:px-5 sm:py-4">
              <AgreeForm
                action={agreeToTeam}
                hidden={{ slug }}
                version={version}
                team={team}
                submit={t("accept")}
                error={agreeError && teams(`errors.${agreeError}`)}
              />
            </Panel>
          </div>
        </>
      ) : (
        <UnknownAgreement version={version} />
      )}
      {/* Their own space asks for the consent too. */}
      {!consentFirst && (
        <Link
          href="/?space=personal"
          className={cn(buttonVariants({ variant: "link" }), "w-fit whitespace-normal")}
        >
          {t("later")}
        </Link>
      )}
      <div id="leave" className="scroll-mt-16">
        <Panel title={teams("leave")} className="border-destructive/40">
          <form action={leaveTeam} className="flex flex-col items-start gap-2.5">
            <input type="hidden" name="slug" value={slug} />
            <p className="max-w-prose text-sm text-muted-foreground">
              {asked.agreed_version ? teams("leaveLead") : t("refuseLead")}
            </p>
            {asked.role === "owner" && (
              <p className="max-w-prose text-sm font-medium">{t("refuseOwner")}</p>
            )}
            {leaveError && (
              <p role="alert" className="max-w-prose text-sm text-destructive">
                {leaveError === "last_owner" ? t("lastOwner") : teams("errors.failed")}
              </p>
            )}
            <ConfirmSubmit
              label={teams("leave")}
              question={teams("leaveConfirm", { team })}
              confirm={teams("leaveYes")}
              cancel={teams("cancel")}
            />
          </form>
        </Panel>
      </div>
      {asked.role === "owner" && (
        <div id="delete" className="scroll-mt-16">
          <Panel title={teams("deleteTeam")} className="border-destructive/40">
            <form action={deleteTeam} className="flex flex-col items-start gap-2.5">
              <input type="hidden" name="slug" value={slug} />
              <p className="max-w-prose text-sm text-muted-foreground">{teams("deleteLead")}</p>
              {query.delete && (
                <p role="alert" className="max-w-prose text-sm text-destructive">
                  {teams("errors.failed")}
                </p>
              )}
              <ConfirmSubmit
                label={teams("deleteTeam")}
                question={teams("deleteConfirm", { team })}
                confirm={teams("deleteYes")}
                cancel={teams("cancel")}
              />
            </form>
          </Panel>
        </div>
      )}
    </section>
  );
}
