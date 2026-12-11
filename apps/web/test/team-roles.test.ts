// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { roleLabel } from "../src/components/teams/role-label";
import {
  cleanRoleName,
  grantable,
  managesRoles,
  membersByRole,
  NEEDS_MATCHES_READ,
  offeredTemplates,
  orderedPermissions,
  permissionKey,
  ROLE_ERRORS,
  ROLE_PERMISSIONS,
  ROLE_TEMPLATES,
  roleAccess,
  roleError,
  samePermissions,
  storedRoleName,
  togglePermission,
  validRoleName,
  within,
} from "../src/lib/team-roles";

const role = (name: string, permissions: string[]) => ({ id: name, name, permissions });
const OWNER = role("owner", ["*"]);
const COACH = role("coach", [...ROLE_TEMPLATES.coach]);
const PLAYER = role("player", [...ROLE_TEMPLATES.player]);
const VIEWER = role("viewer", [...ROLE_TEMPLATES.viewer]);
const DEFAULTS = [OWNER, COACH, PLAYER, VIEWER];
/** A coach the owner let configure the roles. */
const HEAD = role("coach", [...ROLE_TEMPLATES.coach, "roles.manage"]);

describe("a role's permissions", () => {
  it("are listed in the order of the contract, without the owner's own", () => {
    expect(ROLE_PERMISSIONS).toEqual([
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
    ]);
    expect(orderedPermissions(["roles.manage", "team.delete", "*", "matches.read", "x"])).toEqual([
      "matches.read",
      "roles.manage",
    ]);
  });

  it("tick `matches.read` with a permission that needs it", () => {
    for (const permission of NEEDS_MATCHES_READ) {
      expect(togglePermission([], permission, true)).toEqual(["matches.read", permission]);
    }
    expect(togglePermission(["matches.read"], "review.manage", true)).toEqual([
      "matches.read",
      "review.manage",
    ]);
    // The others stand alone.
    expect(togglePermission([], "roster.edit", true)).toEqual(["roster.edit"]);
    expect(togglePermission([], "roles.manage", true)).toEqual(["roles.manage"]);
  });

  it("untick what needs `matches.read` with it, and nothing else", () => {
    expect(togglePermission([...ROLE_TEMPLATES.coach], "matches.read", false)).toEqual([
      "roster.edit",
      "members.manage",
    ]);
    // Unticking a dependent leaves `matches.read` ticked.
    expect(togglePermission([...ROLE_TEMPLATES.player], "review.comment", false)).toEqual([
      "matches.read",
      "matches.upload",
    ]);
  });

  it("never end up breaking the dependency, whatever is ticked or unticked", () => {
    let held: string[] = [];
    const steps = ROLE_PERMISSIONS.flatMap((p) => [
      [p, true] as const,
      ["matches.read", false] as const,
      [p, true] as const,
    ]);
    for (const [permission, on] of steps) {
      held = togglePermission(held, permission, on);
      const needs = held.some((p) => (NEEDS_MATCHES_READ as readonly string[]).includes(p));
      expect(!needs || held.includes("matches.read")).toBe(true);
    }
  });

  it("compare whatever their order", () => {
    expect(samePermissions(["matches.read", "roster.edit"], ["roster.edit", "matches.read"])).toBe(
      true,
    );
    expect(samePermissions(["matches.read"], ["matches.read", "roster.edit"])).toBe(false);
    expect(samePermissions([], [])).toBe(true);
  });
});

describe("what a member may do with a role", () => {
  it("lets the owner change every role but the owner's", () => {
    const access = DEFAULTS.map((r) => roleAccess(r, OWNER));
    expect(access).toEqual(["owner", "editable", "editable", "editable"]);
    expect(grantable(OWNER.permissions)).toEqual([...ROLE_PERMISSIONS]);
  });

  it("locks one's own role, the owner's and any stronger one", () => {
    const manager = role("manager", [...ROLE_TEMPLATES.manager]);
    const roles = [OWNER, HEAD, PLAYER, VIEWER, manager];
    expect(roles.map((r) => roleAccess(r, HEAD))).toEqual([
      "owner",
      "own",
      "editable",
      "editable",
      // `settings.edit` is beyond the coach.
      "stronger",
    ]);
    // A second role with every permission is the owner's to all, whatever its name.
    expect(roleAccess(role("boss", ["*"]), OWNER)).toBe("owner");
    expect(grantable(HEAD.permissions)).not.toContain("settings.edit");
    expect(grantable(HEAD.permissions)).toContain("roles.manage");
  });

  it("knows who configures the roles", () => {
    expect(managesRoles(OWNER.permissions)).toBe(true);
    expect(managesRoles(HEAD.permissions)).toBe(true);
    expect(managesRoles(COACH.permissions)).toBe(false);
    expect(managesRoles(VIEWER.permissions)).toBe(false);
  });

  it("never reads `*` as within a role that lacks it", () => {
    expect(within(["*"], HEAD.permissions)).toBe(false);
    expect(within(["*"], ["*"])).toBe(true);
    expect(within([], [])).toBe(true);
  });
});

describe("the catalogue of templates", () => {
  it("keeps the dependency in every template", () => {
    for (const permissions of Object.values(ROLE_TEMPLATES)) {
      const needs = permissions.some((p) => NEEDS_MATCHES_READ.includes(p));
      expect(!needs || (permissions as readonly string[]).includes("matches.read")).toBe(true);
      expect(orderedPermissions(permissions)).toEqual([...permissions]);
    }
  });

  it("offers the owner every template whose name is free", () => {
    expect(offeredTemplates(DEFAULTS, OWNER)).toEqual([
      "assistant_coach",
      "analyst",
      "manager",
      "captain",
      "standin",
    ]);
    // Names are unique whatever their case.
    const renamed = [OWNER, role("Analyst", []), role("CAPTAIN", [])];
    expect(offeredTemplates(renamed, OWNER)).toEqual([
      "coach",
      "assistant_coach",
      "manager",
      "player",
      "standin",
      "viewer",
    ]);
  });

  it("offers nothing beyond the member's own permissions", () => {
    const roles = [OWNER, HEAD, PLAYER, VIEWER];
    // No manager: `settings.edit` is not the coach's to give.
    expect(offeredTemplates(roles, HEAD)).toEqual([
      "assistant_coach",
      "analyst",
      "captain",
      "standin",
    ]);
    const scout = role("scout", ["matches.read", "review.comment", "roles.manage"]);
    expect(offeredTemplates([OWNER, scout], scout)).toEqual(["standin", "viewer"]);
  });
});

describe("a role's name", () => {
  it("is cleaned and bounded as the API does", () => {
    expect(cleanRoleName("  Head   coach \n")).toBe("Head coach");
    expect(validRoleName("Head coach")).toBe(true);
    expect(validRoleName("")).toBe(false);
    expect(validRoleName("x".repeat(32))).toBe(true);
    expect(validRoleName("x".repeat(33))).toBe(false);
    expect(validRoleName("Owner")).toBe(false);
  });

  it("never hides a character", () => {
    expect(validRoleName("Coach\u200b")).toBe(false);
    expect(validRoleName("\u202eCoach")).toBe(false);
    expect(validRoleName("Entraîneur n°2")).toBe(true);
    expect(validRoleName("Coach\u0007")).toBe(false);
    // A variation selector, a blank filler, a blank braille cell.
    expect(validRoleName("Owner\ufe0f")).toBe(false);
    expect(validRoleName(cleanRoleName("\u3164"))).toBe(false);
    expect(validRoleName("\u2800")).toBe(false);
  });

  it("reads the same however it was typed", () => {
    // An accent typed apart, full-width letters.
    expect(cleanRoleName("Proprie\u0301taire")).toBe("Propri\u00e9taire");
    expect(cleanRoleName("\uff2f\uff57\uff4e\uff45\uff52")).toBe("Owner");
  });

  it("is stored as a role's key when it reads as that role", () => {
    const labels = { owner: ["Owner", "Propriétaire"], analyst: ["Analyst", "Analyste"] };
    expect(storedRoleName("analyste", labels)).toBe("analyst");
    expect(storedRoleName("ANALYST", labels)).toBe("analyst");
    // The owner's translated name is the owner's key, which no role may take.
    expect(validRoleName(storedRoleName("Propriétaire", labels))).toBe(false);
    expect(storedRoleName("Head coach", labels)).toBe("Head coach");
    // A key typed as such, and a name that is no role's own.
    expect(storedRoleName("OWNER", labels)).toBe("owner");
    expect(storedRoleName("constructor", labels)).toBe("constructor");
  });

  it("is translated for the catalogue's keys, shown as written otherwise", () => {
    for (const [messages, coach, standin] of [
      [french, "Coach adjoint", "Remplaçant"],
      [english, "Assistant coach", "Stand-in"],
    ] as const) {
      const t = (key: string) =>
        key
          .split(".")
          .reduce<unknown>((at, k) => (at as Record<string, unknown>)[k], messages.teams);
      const label = (name: string) => roleLabel(t as (key: string) => string, name);
      expect(label("assistant_coach")).toBe(coach);
      expect(label("standin")).toBe(standin);
      expect(label("Head coach")).toBe("Head coach");
      // Every key of the catalogue has its name in both languages.
      for (const key of Object.keys(ROLE_TEMPLATES)) expect(typeof label(key)).toBe("string");
    }
  });
});

describe("the role routes' refusals", () => {
  it("each have a message, as each permission has its label and its sentence", () => {
    for (const messages of [french, english]) {
      const editor = messages.teams.roleEditor;
      for (const code of ROLE_ERRORS) expect(editor.errors).toHaveProperty(code);
      for (const permission of ROLE_PERMISSIONS) {
        expect(editor.permissions).toHaveProperty(permissionKey(permission));
      }
    }
  });

  it("read the API's code, the demo's and anything else", () => {
    for (const code of ROLE_ERRORS) expect(roleError(code, 409)).toBe(code);
    expect(roleError("demo", 403)).toBe("read_only");
    expect(roleError(null, 403)).toBe("forbidden");
    expect(roleError("something_new", 422)).toBe("failed");
    expect(roleError(null, 503)).toBe("failed");
  });
});

describe("members by role", () => {
  it("counts who holds each role", () => {
    const counts = membersByRole([
      { role: { id: "a" } },
      { role: { id: "a" } },
      { role: { id: "b" } },
    ]);
    expect(counts.get("a")).toBe(2);
    expect(counts.get("b")).toBe(1);
    expect(counts.get("c")).toBeUndefined();
  });
});
