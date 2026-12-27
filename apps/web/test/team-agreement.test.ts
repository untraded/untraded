// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { consentSections } from "../src/lib/consent";
import {
  agreedVersion,
  agreementAsked,
  awaitsAgreement,
  teamEntry,
} from "../src/lib/team-agreement";

/** What `redirect` and `notFound` throw here: the address, as Next.js stops the render. */
class Left extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Left(to);
  },
  notFound: () => {
    throw new Left("404");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "s" }), delete: () => {} }),
}));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));

const { acceptInvitation, agreeToTeam, deleteTeam, leaveTeam, setShareSolo } = await import(
  "../src/app/teams/actions"
);
const { getTeam } = await import("../src/lib/api");

/** What the API answers, and what it was asked, in order. */
let answers: { status: number; body?: unknown }[] = [];
const asked: { url: string; method: string; body: unknown }[] = [];
beforeEach(() => {
  answers = [];
  asked.length = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    asked.push({
      url: url.replace(/^https?:\/\/[^/]+/, ""),
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    const { status, body } = answers.shift() ?? { status: 500 };
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  });
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

/** Where a page or an action leads. */
async function leads(run: Promise<unknown>): Promise<string> {
  const error = await run.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (error instanceof Left) return error.message;
  throw error ?? new Error("it led nowhere");
}

const REFUSED = { status: 403, body: { detail: "team_consent_required" } };

describe("the agreement a team waits for", () => {
  it("is where the team opens until it is given", () => {
    const team: { slug: string; agreement_required?: boolean } = { slug: "northwind" };
    expect(awaitsAgreement(team)).toBe(false); // an API that predates it
    expect(teamEntry(team)).toBe("/teams/northwind");
    expect(teamEntry({ ...team, agreement_required: true })).toBe("/teams/northwind/agreement");
  });

  it("is read from the API's refusal of any of the team's addresses, and nothing else", () => {
    const page = "/teams/northwind/agreement";
    expect(agreementAsked("/teams/northwind", 403, REFUSED.body)).toBe(page);
    expect(agreementAsked("/teams/northwind/rounds?map=de_nuke", 403, REFUSED.body)).toBe(page);
    const uploads = { detail: { reason: "team_consent_required" } };
    expect(agreementAsked("/teams/northwind/uploads", 403, uploads)).toBe(page);
    expect(agreementAsked("/teams/northwind", 403, { detail: "forbidden" })).toBeNull();
    expect(agreementAsked("/teams/northwind", 404, REFUSED.body)).toBeNull();
    expect(agreementAsked("/matches", 403, REFUSED.body)).toBeNull();
    expect(agreementAsked("/teams/northwind", 403, null)).toBeNull();
  });

  it("is where every page of the team leads", async () => {
    answers = [REFUSED];
    expect(await leads(getTeam("northwind"))).toBe("/teams/northwind/agreement");
  });

  it("needs the box ticked and the version read", () => {
    expect(agreedVersion(form({ text_version: "1", agree: "on" }))).toBe("1");
    expect(agreedVersion(form({ text_version: "1" }))).toBeNull();
    expect(agreedVersion(form({ agree: "on" }))).toBeNull();
    expect(agreedVersion(form({ agree: "on", text_version: "x".repeat(65) }))).toBeNull();
  });
});

describe("joining a team", () => {
  const token = "mock-valid-token";
  const read = { token, text_version: "1", agree: "on" };

  it("asks the API nothing without the box", async () => {
    const to = await leads(acceptInvitation(form({ token, text_version: "1" })));
    expect(to).toBe(`/join/${token}?error=agree#answer`);
    expect(asked).toEqual([]);
  });

  it("sends the version the page showed, then opens the team", async () => {
    answers = [{ status: 200, body: { slug: "northwind" } }];
    expect(await leads(acceptInvitation(form(read)))).toBe("/teams/northwind");
    expect(asked).toEqual([
      { url: `/team-invitations/${token}/accept`, method: "POST", body: { text_version: "1" } },
    ]);
  });

  it("has the text read again when it changed meanwhile", async () => {
    answers = [REFUSED];
    expect(await leads(acceptInvitation(form(read)))).toBe(`/join/${token}?error=version#answer`);
  });

  it("says why the link or the player is refused", async () => {
    for (const [status, code, shown] of [
      [404, "invitation_invalid", "invitation_invalid"],
      [409, "already_member", "already_member"],
      [403, "consent_required", "consent_required"],
      [403, "teams_closed", "teams_closed"],
      [403, "demo", "read_only"],
      [500, "boom", "failed"],
    ] as const) {
      answers = [{ status, body: { detail: code } }];
      expect(await leads(acceptInvitation(form(read)))).toBe(`/join/${token}?error=${shown}`);
      for (const { teams } of [english, french]) expect(teams.errors).toHaveProperty(shown);
    }
  });
});

describe("a member who has not agreed", () => {
  const read = { slug: "northwind", text_version: "1", agree: "on" };
  const page = "/teams/northwind/agreement";

  it("opens the team by agreeing to the text they read", async () => {
    expect(await leads(agreeToTeam(form({ slug: "northwind", text_version: "1" })))).toBe(
      `${page}?error=agree#answer`,
    );
    expect(asked).toEqual([]);
    answers = [{ status: 204 }, REFUSED, { status: 403, body: { detail: "consent_required" } }];
    expect(await leads(agreeToTeam(form(read)))).toBe("/teams/northwind");
    expect(asked).toEqual([{ url: page, method: "POST", body: { text_version: "1" } }]);
    expect(await leads(agreeToTeam(form(read)))).toBe(`${page}?error=version#answer`);
    expect(await leads(agreeToTeam(form(read)))).toBe("/welcome");
  });

  it("may leave, and learns why not on the same page", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const me = {
      id,
      workspaces: [{ kind: "team", slug: "northwind", agreement_required: true }],
    };
    answers = [{ status: 200, body: me }, { status: 204 }];
    expect(await leads(leaveTeam(form({ slug: "northwind" })))).toBe("/teams?done=left");
    expect(asked[1]).toMatchObject({ url: `/teams/northwind/members/${id}`, method: "DELETE" });
    answers = [
      { status: 200, body: me },
      { status: 409, body: { detail: "last_owner" } },
    ];
    expect(await leads(leaveTeam(form({ slug: "northwind" })))).toBe(
      `${page}?leave=last_owner#leave`,
    );
  });

  it("deletes the team they own, or reads on the same page that it failed", async () => {
    const waits = { kind: "team", slug: "northwind", agreement_required: true };
    const failed = { status: 500, body: { detail: "boom" } };
    answers = [{ status: 202 }];
    expect(await leads(deleteTeam(form({ slug: "northwind" })))).toBe("/teams?done=deleted");
    expect(asked).toEqual([{ url: "/teams/northwind", method: "DELETE", body: null }]);
    answers = [failed, { status: 200, body: { id: "me", workspaces: [waits] } }];
    expect(await leads(deleteTeam(form({ slug: "northwind" })))).toBe(
      `${page}?delete=failed#delete`,
    );
    // An owner who agreed has the members page to go back to.
    const agreed = { ...waits, agreement_required: false };
    answers = [failed, { status: 200, body: { id: "me", workspaces: [agreed] } }];
    expect(await leads(deleteTeam(form({ slug: "northwind" })))).toMatch(
      /^\/teams\/northwind\/members\?/,
    );
  });

  it("stops sharing their solo matches from the settings", async () => {
    answers = [{ status: 204 }];
    expect(await leads(setShareSolo(form({ slug: "northwind", share: "off" })))).toBe(
      "/settings#teams",
    );
    expect(asked).toEqual([
      { url: "/teams/northwind/share-solo", method: "PUT", body: { share: false } },
    ]);
  });
});

describe("a team's upload refused for want of agreements", () => {
  it("says so, and that the demo can be sent again, in both languages", () => {
    for (const [messages, again] of [
      [english, /again/],
      [french, /renvo/i],
    ] as const) {
      expect(messages.upload.reasons.roster_not_agreed).toMatch(again);
      expect(messages.upload.reasons.roster_not_agreed).not.toBe(
        messages.upload.reasons.not_enough_roster,
      );
    }
  });
});

describe("the text of the agreement", () => {
  const texts = (messages: typeof english) =>
    Object.entries(messages.teamAgreement).filter(([key]) => /^v\d+$/.test(key));

  it("is whole in both languages, its lines numbered without a gap", () => {
    for (const [locale, messages] of [
      ["en", english],
      ["fr", french as typeof english],
    ] as const) {
      expect(texts(messages).map(([key]) => key)).toEqual(["v1"]);
      const { v1 } = messages.teamAgreement;
      const sections = consentSections(v1);
      expect(sections).toEqual(sections.map((_, i) => `s${i + 1}`));
      const t = createTranslator({ locale, messages, namespace: "teamAgreement.v1" });
      const say = t as unknown as (key: string, values: object) => string;
      const whole = createTranslator({ locale, messages, namespace: "teamAgreement" });
      const markup = whole.markup as unknown as (key: string, values: object) => string;
      expect(Object.keys(v1.short)).toEqual(["i1", "i2", "i3", "i4", "i5", "i6"]);
      const lines = (tree: object, path = ""): string[] =>
        Object.entries(tree).flatMap(([key, value]) =>
          typeof value === "string" ? [`${path}${key}`] : lines(value, `${path}${key}.`),
        );
      for (const line of lines(v1)) {
        const said = markup(`v1.${line}`, { team: "Northwind", b: (chunks: string) => chunks });
        expect(said).not.toMatch(/[{}<>]|teamAgreement\./);
      }
      for (const section of sections) {
        const items = Object.keys(v1[section as "s1"]).filter((key) => /^i\d/.test(key));
        expect(items).toEqual(items.map((_, i) => `i${i + 1}`));
      }
      // The player reads which team they answer, in the title and beside the box.
      expect(say("title", { team: "Northwind" })).toContain("Northwind");
      expect(say("box", { team: "Northwind" })).toContain("Northwind");
    }
  });
});
