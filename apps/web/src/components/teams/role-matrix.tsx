// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check, Minus } from "lucide-react";
import { useState } from "react";
import { saveRolePermissions } from "@/app/teams/role-actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { type RolePermission, samePermissions, togglePermission } from "@/lib/team-roles";

export type MatrixRole = {
  id: string;
  /** The role's name as shown (translated for a template's). */
  label: string;
  permissions: RolePermission[];
  /** How many members hold it, already worded. */
  members: string;
  /** Why the role is read-only here; `null` when its permissions can be changed. */
  locked: string | null;
};

export type MatrixPermission = { key: RolePermission; label: string; hint: string };

type Labels = {
  caption: string;
  permission: string;
  yes: string;
  no: string;
  notYours: string;
  save: string;
  unsaved: string;
  /** With `{role}` and `{permission}` to fill in. */
  cell: string;
  /** With `{role}` to fill in. */
  saveFor: string;
};

const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

/**
 * The permissions of a team's roles: a table from 768 px (a permission per row, a role per
 * column), a block per role below. A role's ticks are kept here until its own "Save" sends them:
 * ticking a permission that needs `matches.read` ticks it too, unticking `matches.read` unticks
 * those that need it. A read-only role shows marks, not boxes, with the reason under its name.
 */
export function RoleMatrix({
  slug,
  roles,
  permissions,
  grantable,
  labels,
}: {
  slug: string;
  roles: MatrixRole[];
  permissions: MatrixPermission[];
  /** The permissions the member may give: those of their own role. */
  grantable: RolePermission[];
  labels: Labels;
}) {
  const [drafts, setDrafts] = useState<Record<string, RolePermission[]>>({});
  const held = (role: MatrixRole) => drafts[role.id] ?? role.permissions;
  const changed = (role: MatrixRole) => !samePermissions(held(role), role.permissions);
  const toggle = (role: MatrixRole, permission: RolePermission, on: boolean) =>
    setDrafts((d) => ({
      ...d,
      [role.id]: togglePermission(d[role.id] ?? role.permissions, permission, on),
    }));

  const mark = (role: MatrixRole, permission: MatrixPermission, place: "table" | "block") => {
    const on = held(role).includes(permission.key);
    if (role.locked) {
      return on ? (
        <>
          <Check aria-hidden="true" className="size-4 shrink-0 text-foreground" />
          <span className="sr-only">{labels.yes}</span>
        </>
      ) : (
        <>
          <Minus aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">{labels.no}</span>
        </>
      );
    }
    const mayGive = grantable.includes(permission.key);
    const name = fill(labels.cell, { role: role.label, permission: permission.label });
    // Alone in its cell, the box answers a click around it too; in a block, its line's label does.
    const Around = place === "block" ? "span" : "label";
    return (
      <Around
        className={
          place === "block" ? "flex" : "grid size-7 place-items-center pointer-coarse:size-11"
        }
      >
        <input
          type="checkbox"
          // In a block the text beside the box names it; in the table nothing else does.
          aria-label={
            place === "block" && mayGive
              ? undefined
              : mayGive
                ? name
                : `${name}. ${labels.notYours}`
          }
          title={mayGive ? undefined : labels.notYours}
          checked={on}
          disabled={!mayGive}
          onChange={(event) => toggle(role, permission.key, event.target.checked)}
          className="size-4 shrink-0 accent-primary disabled:opacity-40"
        />
      </Around>
    );
  };

  const save = (role: MatrixRole) =>
    role.locked ? null : (
      <form action={saveRolePermissions} className="flex flex-col items-center gap-1">
        <input type="hidden" name="slug" value={slug} />
        <input type="hidden" name="role_id" value={role.id} />
        {held(role).map((p) => (
          <input key={p} type="hidden" name="permissions" value={p} />
        ))}
        <Button
          type="submit"
          variant={changed(role) ? "default" : "outline"}
          size="sm"
          disabled={!changed(role)}
          aria-label={fill(labels.saveFor, { role: role.label })}
        >
          {labels.save}
        </Button>
        <span aria-live="polite" className="min-h-4 text-center text-xs text-muted-foreground">
          {changed(role) ? labels.unsaved : ""}
        </span>
      </form>
    );

  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">{labels.caption}</caption>
          <thead>
            <tr className="border-b border-border align-bottom">
              <th
                scope="col"
                className="sticky left-0 z-10 min-w-60 bg-card py-2 text-left text-xs font-medium text-muted-foreground"
              >
                {labels.permission}
              </th>
              {roles.map((role) => (
                <th key={role.id} scope="col" className="w-28 min-w-28 px-2 py-2 font-normal">
                  <span className="block font-semibold break-words">{role.label}</span>
                  <span className="block text-xs text-muted-foreground">{role.members}</span>
                  {role.locked && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {role.locked}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {permissions.map((permission) => (
              <tr key={permission.key} className="border-b border-line-soft">
                <th scope="row" className="sticky left-0 z-10 bg-card py-2 text-left font-normal">
                  <span className="block font-medium">{permission.label}</span>
                  <span className="block text-xs text-muted-foreground">{permission.hint}</span>
                </th>
                {roles.map((role) => (
                  <td key={role.id} className="px-2 py-2">
                    <span className="flex justify-center">{mark(role, permission, "table")}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="sticky left-0 z-10 bg-card" />
              {roles.map((role) => (
                <td key={role.id} className="px-2 pt-2.5 pb-2 align-top">
                  {save(role)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <ul className="md:hidden">
        {roles.map((role) => (
          <li key={role.id} className="border-t border-border py-3 first:border-t-0">
            <h3 className="text-sm font-semibold break-words">{role.label}</h3>
            <p className="text-xs text-muted-foreground">
              {role.members}
              {role.locked && ` · ${role.locked}`}
            </p>
            <ul className="mt-2 flex flex-col">
              {permissions.map((permission) => {
                const Row = role.locked ? "div" : "label";
                return (
                  <li key={permission.key} className="border-t border-line-soft first:border-t-0">
                    <Row
                      className={cn(
                        "flex min-h-11 items-start gap-2.5 py-2 text-sm",
                        !role.locked && "cursor-pointer",
                      )}
                    >
                      <span className="mt-0.5 flex">{mark(role, permission, "block")}</span>
                      <span className="min-w-0">
                        <span className="block font-medium">{permission.label}</span>
                        <span className="block text-xs text-muted-foreground">
                          {permission.hint}
                        </span>
                      </span>
                    </Row>
                  </li>
                );
              })}
            </ul>
            {!role.locked && <div className="mt-2 flex justify-start">{save(role)}</div>}
          </li>
        ))}
      </ul>
    </>
  );
}
