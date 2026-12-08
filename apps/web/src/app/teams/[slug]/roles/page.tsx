// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { CircleCheck, OctagonX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { createRole, deleteRole, renameRole } from "@/app/teams/role-actions";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { roleLabel } from "@/components/teams/role-label";
import { type MatrixRole, RoleMatrix } from "@/components/teams/role-matrix";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { findTeamInvitations, getMe, getTeam } from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  grantable,
  MAX_ROLES,
  managesRoles,
  membersByRole,
  NEEDS_MATCHES_READ,
  offeredTemplates,
  orderedPermissions,
  permissionKey,
  ROLE_ERRORS,
  ROLE_NAME_MAX,
  ROLE_PERMISSIONS,
  ROLE_TEMPLATES,
  roleAccess,
} from "@/lib/team-roles";
import { allows, teamHref, validTeamParam } from "@/lib/teams";

type Params = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
};

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!validTeamParam(slug)) return {};
  const [team, t] = await Promise.all([getTeam(slug), getTranslations("teams")]);
  return team && managesRoles(team.my_role.permissions)
    ? { title: `${t("roleEditor.title")} · ${team.name}` }
    : {};
}

const DONE = ["created", "saved", "renamed", "deleted"] as const;

/**
 * A team's roles and what each may do, for a member who holds `roles.manage` (the 404 page for
 * anyone else): the permissions of every role, then renaming and deleting a role, then creating
 * one from a template or empty. A role the member may not touch (the owner's, their own, one
 * stronger than theirs) is read-only and says why; the API refuses the rest anyway. Nothing can
 * be changed in the read-only demo.
 */
export default async function TeamRoles({ params, searchParams }: Params) {
  const { slug } = await params;
  if (!validTeamParam(slug)) notFound();
  const [me, t, query] = await Promise.all([getMe(), getTranslations("teams"), searchParams]);
  if (!me) redirect("/");
  const team = await getTeam(slug);
  if (!team) redirect("/");
  const mine = team.my_role;
  if (!managesRoles(mine.permissions)) notFound();
  const demo = me.demo === true;
  const done = DONE.find((d) => d === query.done);
  const error = query.error ? (ROLE_ERRORS.find((e) => e === query.error) ?? "failed") : null;
  const counts = membersByRole(team.members);
  // A live invitation link holds its role too. Only who manages the members reads the links:
  // for anyone else, the API's refusal says it.
  const links = allows(mine.permissions, "members.manage")
    ? membersByRole((await findTeamInvitations(team.slug)) ?? [])
    : new Map<string, number>();
  const mayGive = grantable(mine.permissions);
  const roles = team.roles.map((role) => {
    const access = roleAccess(role, mine);
    const owner = access === "owner";
    return {
      id: role.id,
      label: roleLabel(t, role.name),
      // The owner's `*` reads as every permission a role may hold.
      permissions: owner ? [...ROLE_PERMISSIONS] : orderedPermissions(role.permissions),
      held: counts.get(role.id) ?? 0,
      linked: (links.get(role.id) ?? 0) > 0,
      editable: access === "editable" && !demo,
      reason:
        access !== "editable"
          ? t(`roleEditor.reasons.${access}`)
          : demo
            ? t("roleEditor.reasons.demo")
            : null,
    };
  });
  const matrixRoles: MatrixRole[] = roles.map((role) => ({
    id: role.id,
    label: role.label,
    permissions: role.permissions,
    members: t("roleEditor.membersCount", { count: role.held }),
    locked: role.reason,
  }));
  const editable = roles.filter((role) => role.editable);
  const templates = offeredTemplates(team.roles, mine);
  const full = team.roles.length >= MAX_ROLES;
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold break-words md:text-[1.75rem]">
        {t("roleEditor.title")}
      </h1>
      <p className="mb-5 text-[0.8125rem]">
        <Link
          href={teamHref(team.slug, "members")}
          className="text-link underline underline-offset-3"
        >
          {t("roleEditor.back")}
        </Link>
        <span className="text-muted-foreground"> · {team.name}</span>
      </p>
      <div className="flex flex-col gap-4">
        {(done || error) && (
          <p
            id="notice"
            role={error ? "alert" : "status"}
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-sm",
              error ? "border-destructive/40 text-destructive" : "border-border bg-card",
            )}
          >
            {error ? (
              <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-win" />
            )}
            {error ? t(`roleEditor.errors.${error}`) : t(`roleEditor.done.${done}`)}
          </p>
        )}
        {demo && (
          <p className="rounded-md border border-dashed border-border bg-card px-3.5 py-2.5 text-sm text-muted-foreground">
            {t("readOnly")}
          </p>
        )}
        <Panel
          title={t("roleEditor.matrix")}
          aside={
            <span className="tabular-nums">
              {t("roleEditor.rolesCount", { count: team.roles.length, max: MAX_ROLES })}
            </span>
          }
          flush
        >
          <p className="max-w-prose border-b border-line-soft px-3.5 py-3 text-[0.8125rem] text-muted-foreground">
            {t("roleEditor.lead")}
            {!demo && mayGive.length < ROLE_PERMISSIONS.length && ` ${t("roleEditor.grantHint")}`}
          </p>
          <RoleMatrix
            slug={team.slug}
            roles={matrixRoles}
            grantable={mayGive}
            permissions={ROLE_PERMISSIONS.map((key) => ({
              key,
              label: t(`roleEditor.permissions.${permissionKey(key)}.label`),
              hint: `${t(`roleEditor.permissions.${permissionKey(key)}.hint`)}${
                NEEDS_MATCHES_READ.includes(key) ? ` ${t("roleEditor.needsRead")}` : ""
              }`,
            }))}
            labels={{
              caption: t("roleEditor.matrix"),
              permission: t("roleEditor.permission"),
              yes: t("roleEditor.yes"),
              no: t("roleEditor.no"),
              notYours: t("roleEditor.notYours"),
              save: t("roleEditor.save"),
              unsaved: t("roleEditor.unsaved"),
              cell: t.raw("roleEditor.cell"),
              saveFor: t.raw("roleEditor.saveFor"),
            }}
          />
        </Panel>
        {editable.length > 0 && (
          <Panel title={t("roleEditor.manage")} flush>
            <ul>
              {editable.map((role) => (
                <li
                  key={role.id}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-soft px-3.5 py-2.5 text-sm first:border-t-0"
                >
                  <form action={renameRole} className="flex min-w-0 flex-1 basis-64 gap-2">
                    <input type="hidden" name="slug" value={team.slug} />
                    <input type="hidden" name="role_id" value={role.id} />
                    <input type="hidden" name="shown" value={role.label} />
                    <input
                      name="name"
                      required
                      maxLength={ROLE_NAME_MAX}
                      defaultValue={role.label}
                      key={role.label}
                      autoComplete="off"
                      aria-label={t("roleEditor.nameOf", { role: role.label })}
                      className="h-7 min-w-0 flex-1 rounded-sm border border-input bg-card px-2 text-[0.8125rem]"
                    />
                    <Button
                      type="submit"
                      variant="outline"
                      size="sm"
                      aria-label={t("roleEditor.renameFor", { role: role.label })}
                    >
                      {t("roleEditor.rename")}
                    </Button>
                  </form>
                  <div className="flex-1 basis-64 text-[0.8125rem] sm:text-right">
                    {role.held > 0 ? (
                      <p className="text-muted-foreground">
                        {t("roleEditor.inUse", { count: role.held })}
                      </p>
                    ) : role.linked ? (
                      <p className="text-muted-foreground">{t("roleEditor.linked")}</p>
                    ) : (
                      <form action={deleteRole} className="inline-flex sm:justify-end">
                        <input type="hidden" name="slug" value={team.slug} />
                        <input type="hidden" name="role_id" value={role.id} />
                        <ConfirmSubmit
                          size="sm"
                          label={t("roleEditor.delete")}
                          labelFor={t("roleEditor.deleteFor", { role: role.label })}
                          question={t("roleEditor.deleteConfirm", { role: role.label })}
                          confirm={t("roleEditor.deleteYes")}
                          cancel={t("cancel")}
                        />
                      </form>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {!demo && (
          <Panel title={t("roleEditor.create")}>
            {full ? (
              <p className="max-w-prose text-sm text-muted-foreground">
                {t("roleEditor.full", { max: MAX_ROLES })}
              </p>
            ) : (
              <form action={createRole} className="flex flex-col items-start gap-3">
                <input type="hidden" name="slug" value={team.slug} />
                <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
                  {t("roleEditor.createLead")}
                </p>
                <div className="flex w-full flex-wrap items-start gap-x-4 gap-y-3">
                  <label className="flex flex-col gap-1 text-sm font-medium">
                    {t("roleEditor.template")}
                    <select
                      name="template"
                      defaultValue=""
                      className="h-9 min-w-56 rounded-md border border-input bg-card px-2.5 font-normal"
                    >
                      <option value="">{t("roleEditor.blank")}</option>
                      {templates.map((key) => (
                        <option key={key} value={key}>
                          {t("roleEditor.templateLine", {
                            role: roleLabel(t, key),
                            count: ROLE_TEMPLATES[key].length,
                          })}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                    {t("roleEditor.name")}
                    <input
                      name="name"
                      maxLength={ROLE_NAME_MAX}
                      autoComplete="off"
                      aria-describedby="role-name-hint"
                      className="h-9 w-64 max-w-full rounded-md border border-input bg-card px-2.5 text-sm font-normal"
                    />
                    <span id="role-name-hint" className="text-xs font-normal text-muted-foreground">
                      {t("roleEditor.nameHint")}
                    </span>
                  </label>
                </div>
                <Button type="submit">{t("roleEditor.createButton")}</Button>
              </form>
            )}
          </Panel>
        )}
      </div>
    </>
  );
}
