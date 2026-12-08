// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import english from "@/../messages/en.json";
import french from "@/../messages/fr.json";
import {
  type ApiResult,
  createTeamRole,
  deleteTeamRole,
  findTeam,
  refusalCode,
  refusedField,
  updateTeamRole,
} from "@/lib/api";
import {
  cleanRoleName,
  isRolePermission,
  isRoleTemplate,
  orderedPermissions,
  ROLE_TEMPLATES,
  type RoleError,
  roleError,
  storedRoleName,
  validRoleName,
} from "@/lib/team-roles";
import { teamHref } from "@/lib/teams";

// The writes of a team's roles, as `docs/contrat-api-roles.md` (HQ) names them. Every input is
// checked here before it reaches an API path; the API and the database check the permissions and
// the rules again. A refusal comes back in the page's address as its code
// (`?error=role_in_use`), never with anything else.

const SLUG = /^[a-z0-9-]{3,32}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every translated role name, by its key, in every language of the site. */
const LABELS: Record<string, string[]> = {};
for (const { teams } of [english, french]) {
  for (const [key, label] of Object.entries({ ...teams.roles, ...teams.roleEditor.names })) {
    LABELS[key] = [...(LABELS[key] ?? []), label];
  }
}

/** A typed name, cleaned, as it will be stored (a translated role's name is its key). */
function nameOf(formData: FormData): string {
  return storedRoleName(cleanRoleName(field(formData, "name")), LABELS);
}

type Done = "created" | "saved" | "renamed" | "deleted";

function field(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

function slugOf(formData: FormData): string | null {
  const slug = field(formData, "slug");
  return SLUG.test(slug) ? slug.toLowerCase() : null;
}

/** Back to the roles page, with what happened. Role names show on the members page and the
 * team's home too. */
function back(slug: string, outcome: { done: Done } | { error: RoleError }): never {
  const roles = teamHref(slug, "roles");
  revalidatePath(roles);
  revalidatePath(teamHref(slug, "members"));
  revalidatePath(teamHref(slug));
  const query = "done" in outcome ? `done=${outcome.done}` : `error=${outcome.error}`;
  redirect(`${roles}?${query}#notice`);
}

function errorOf(result: ApiResult): RoleError {
  if (refusedField(result) === "name") return "invalid_name";
  return roleError(refusalCode(result), result.status);
}

/** Creates a role: from a template of the catalogue (its key is the name, its permissions come
 * with it), or empty under a name of the member's choosing. */
export async function createRole(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  if (!slug) return;
  const template = field(formData, "template");
  let role: { name: string; permissions: string[] };
  if (template) {
    if (!isRoleTemplate(template)) back(slug, { error: "failed" });
    role = { name: template, permissions: [...ROLE_TEMPLATES[template]] };
  } else {
    const name = nameOf(formData);
    if (!validRoleName(name)) back(slug, { error: "invalid_name" });
    role = { name, permissions: [] };
  }
  const result = await createTeamRole(slug, role);
  back(slug, result.ok ? { done: "created" } : { error: errorOf(result) });
}

/** Sets a role's permissions to those ticked: known ones only, once each. */
export async function saveRolePermissions(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const role = field(formData, "role_id");
  if (!slug || !UUID.test(role)) return;
  const sent = formData.getAll("permissions").map(String);
  if (!sent.every(isRolePermission)) back(slug, { error: "unknown_permission" });
  // A permission this site does not know (a newer API's) is not in the matrix: the role keeps it.
  const team = await findTeam(slug);
  if (!team) back(slug, { error: "failed" });
  const kept = (team.roles.find((r) => r.id === role)?.permissions ?? []).filter(
    (p) => p !== "*" && !isRolePermission(p),
  );
  const result = await updateTeamRole(slug, role, {
    permissions: [...orderedPermissions(sent), ...kept],
  });
  back(slug, result.ok ? { done: "saved" } : { error: errorOf(result) });
}

/** Renames a role. A name left as the page showed it (a translated template's, say) changes
 * nothing: it would otherwise replace the key the site translates. */
export async function renameRole(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const role = field(formData, "role_id");
  if (!slug || !UUID.test(role)) return;
  if (cleanRoleName(field(formData, "name")) === cleanRoleName(field(formData, "shown"))) {
    redirect(teamHref(slug, "roles"));
  }
  const name = nameOf(formData);
  if (!validRoleName(name)) back(slug, { error: "invalid_name" });
  // Its own name in another language or case ("Player" for "Joueur") changes nothing either.
  const team = await findTeam(slug);
  if (team?.roles.find((r) => r.id === role)?.name === name) redirect(teamHref(slug, "roles"));
  const result = await updateTeamRole(slug, role, { name });
  back(slug, result.ok ? { done: "renamed" } : { error: errorOf(result) });
}

/** Deletes a role, after the page's confirmation. */
export async function deleteRole(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const role = field(formData, "role_id");
  if (!slug || !UUID.test(role)) return;
  const result = await deleteTeamRole(slug, role);
  back(slug, result.ok ? { done: "deleted" } : { error: errorOf(result) });
}
