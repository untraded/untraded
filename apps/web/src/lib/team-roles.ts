// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A team's configurable roles (`docs/contrat-api-roles.md` in the HQ): the permissions a role may
// hold, what they need, the catalogue of templates the site offers, and which roles a member may
// touch. The site only mirrors the rules to show what will be refused; the database decides.

import type { Role } from "./api";

/** The permissions a role may be given, in the order the matrix shows them. `team.delete` and
 * `*` are the owner's alone: no role is given them. */
export const ROLE_PERMISSIONS = [
  "matches.read",
  "matches.upload",
  "review.comment",
  "review.manage",
  "stratbook.edit",
  "discord.manage",
  "roster.edit",
  "members.manage",
  "settings.edit",
  "roles.manage",
] as const;
export type RolePermission = (typeof ROLE_PERMISSIONS)[number];

/** The permissions that make no sense without reading the team's matches. */
export const NEEDS_MATCHES_READ: readonly RolePermission[] = [
  "matches.upload",
  "review.comment",
  "review.manage",
  "stratbook.edit",
  "discord.manage",
];

/** A team holds 12 roles at most, the owner's included. */
export const MAX_ROLES = 12;
export const ROLE_NAME_MAX = 32;

export function isRolePermission(value: string): value is RolePermission {
  return (ROLE_PERMISSIONS as readonly string[]).includes(value);
}

/** A permission's key in the messages, where a dot would nest (`matches_read`). */
export function permissionKey(permission: RolePermission): string {
  return permission.replace(".", "_");
}

/** Known permissions only, once each, in the matrix's order. */
export function orderedPermissions(permissions: readonly string[]): RolePermission[] {
  return ROLE_PERMISSIONS.filter((p) => permissions.includes(p));
}

/**
 * A role's permissions after one is ticked or unticked: ticking one that needs `matches.read`
 * ticks it too, and unticking `matches.read` unticks those that need it.
 */
export function togglePermission(
  permissions: readonly string[],
  permission: RolePermission,
  on: boolean,
): RolePermission[] {
  const next = new Set<string>(permissions);
  if (on) {
    next.add(permission);
    if (NEEDS_MATCHES_READ.includes(permission)) next.add("matches.read");
  } else {
    next.delete(permission);
    if (permission === "matches.read") for (const p of NEEDS_MATCHES_READ) next.delete(p);
  }
  return orderedPermissions([...next]);
}

/** Whether both lists hold the same permissions, whatever their order. */
export function samePermissions(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((p) => b.includes(p));
}

/** Whether a role with `mine` holds every one of `permissions` (`*` holds them all). */
export function within(permissions: readonly string[], mine: readonly string[]): boolean {
  return mine.includes("*") || permissions.every((p) => p !== "*" && mine.includes(p));
}

/** The permissions a member may give to a role: those their own role holds. */
export function grantable(mine: readonly string[]): RolePermission[] {
  return ROLE_PERMISSIONS.filter((p) => mine.includes("*") || mine.includes(p));
}

/** Whether a role may configure the team's roles. */
export function managesRoles(mine: readonly string[]): boolean {
  return mine.includes("*") || mine.includes("roles.manage");
}

/**
 * What a member who manages roles may do with one: `editable`, or why not. The owner's role is
 * nobody's to change (`owner`), nor is one's own (`own`), nor one that holds a permission one's
 * own role lacks (`stronger`).
 */
export type RoleAccess = "editable" | "owner" | "own" | "stronger";

export function roleAccess(role: Role, mine: Role): RoleAccess {
  if (role.name === "owner" || role.permissions.includes("*")) return "owner";
  if (role.id === mine.id) return "own";
  return within(role.permissions, mine.permissions) ? "editable" : "stronger";
}

/** The catalogue of templates: a role created from one takes its key as its name, which the
 * site translates (`roleLabel`), and these permissions; everything can be changed afterwards. */
export const ROLE_TEMPLATES = {
  coach: [
    "matches.read",
    "matches.upload",
    "review.comment",
    "review.manage",
    "stratbook.edit",
    "discord.manage",
    "roster.edit",
    "members.manage",
  ],
  assistant_coach: [
    "matches.read",
    "matches.upload",
    "review.comment",
    "review.manage",
    "stratbook.edit",
  ],
  analyst: ["matches.read", "matches.upload", "review.comment", "review.manage"],
  manager: ["matches.read", "roster.edit", "members.manage", "settings.edit"],
  captain: ["matches.read", "matches.upload", "review.comment", "review.manage", "stratbook.edit"],
  player: ["matches.read", "matches.upload", "review.comment"],
  standin: ["matches.read", "review.comment"],
  viewer: ["matches.read"],
} as const satisfies Record<string, readonly RolePermission[]>;
export type RoleTemplate = keyof typeof ROLE_TEMPLATES;

export function isRoleTemplate(name: string): name is RoleTemplate {
  return Object.hasOwn(ROLE_TEMPLATES, name);
}

/** The templates a member may start a role from: none whose name the team already uses (names
 * are unique whatever their case), none with a permission their own role lacks. */
export function offeredTemplates(roles: readonly Role[], mine: Role): RoleTemplate[] {
  const taken = new Set(roles.map((r) => r.name.toLowerCase()));
  return (Object.keys(ROLE_TEMPLATES) as RoleTemplate[]).filter(
    (key) => !taken.has(key) && within(ROLE_TEMPLATES[key], mine.permissions),
  );
}

/** A role's name as the API cleans it, spaces folded and trimmed, in one written form (NFKC):
 * an accent typed apart or a full-width letter reads, and compares, as the usual one. */
export function cleanRoleName(name: string): string {
  return name.normalize("NFKC").split(/\s+/).filter(Boolean).join(" ");
}

/** Whether a cleaned name may be a role's: 1 to 32 characters, never the owner's, and nothing
 * that does not show (control, format and ignorable characters, the blank braille cell): a name
 * must read as it is written. Emoji built with a joiner or a variation selector are refused too.
 * Look-alike letters of another script are beyond the site: the API is where to stop them. */
export function validRoleName(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= ROLE_NAME_MAX &&
    name.toLowerCase() !== "owner" &&
    !/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(name)
  );
}

/**
 * The name to store for one a member typed. A name that reads as a translated role (in any
 * language of `labels`, whatever its case) is that role's key, so that it stays translated and no
 * role passes for another: "Analyste" is `analyst`, and "Propriétaire" is `owner`, which no role
 * may take. Any other name is kept as typed.
 */
export function storedRoleName(name: string, labels: Readonly<Record<string, string[]>>): string {
  const typed = name.toLowerCase();
  for (const [key, shown] of Object.entries(labels)) {
    if (key === typed || shown.some((label) => label.toLowerCase() === typed)) return key;
  }
  return name;
}

/** How many members hold each role, by the role's id. */
export function membersByRole(
  members: readonly { role: { id: string } }[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const m of members) counts.set(m.role.id, (counts.get(m.role.id) ?? 0) + 1);
  return counts;
}

/** The codes the role routes refuse with, each with its message (`teams.roleEditor.errors`);
 * `read_only` is the public demo's refusal, `failed` anything else. */
export const ROLE_ERRORS = [
  "team_not_found",
  "role_not_found",
  "forbidden",
  "role_too_high",
  "unknown_permission",
  "needs_matches_read",
  "invalid_name",
  "role_name_taken",
  "role_in_use",
  "too_many_roles",
  "read_only",
  "failed",
] as const;
export type RoleError = (typeof ROLE_ERRORS)[number];

/** Why a role write was refused, as a code the page knows how to say: from the refusal's own
 * code (`refusalCode`) and its HTTP status. */
export function roleError(raw: string | null, status: number): RoleError {
  const code = raw === "demo" ? "read_only" : raw;
  const known = ROLE_ERRORS.find((e) => e === code);
  if (known) return known;
  return status === 403 ? "forbidden" : "failed";
}
