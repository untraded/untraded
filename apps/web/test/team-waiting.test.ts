// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the team's pages say of an agreement still missing, and of a team left or deleted.
import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { renderToReadableStream } from "react-dom/server.edge";
import { beforeEach, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import type { Team } from "../src/lib/api";

const now = vi.hoisted(() => ({
  locale: "en",
  signedIn: true,
  teams: [] as { kind: string; slug: string; name?: string; agreement_required?: boolean }[],
  /** Of the roster, seen from the upload page. */
  agreed: [] as (boolean | null)[],
}));

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({
      locale: now.locale,
      messages: now.locale === "fr" ? french : english,
      namespace,
    }),
  getLocale: async () => now.locale,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/lib/onboarding", () => ({ onboardingStep: () => null }));
vi.mock("@/app/teams/actions", () => ({ acceptInvitation: async () => {} }));
vi.mock("@/lib/api", () => ({
  PUBLIC_API_PATH: "/api",
  findInvitation: async () => ({
    team_name: "Northwind",
    role: "player",
    expires_at: "2026-12-31T12:00:00Z",
    text_version: "1",
  }),
  getMe: async () => (now.signedIn ? { id: "me", workspaces: now.teams } : null),
  getTeam: async () => ({
    slug: "northwind",
    my_role: { permissions: ["matches.read", "matches.upload"] },
    members: now.agreed.map((agreed, i) => ({
      display_name: `P${i + 1}`,
      roster: "starter",
      agreed,
    })),
  }),
  getTeamUploads: async () => ({ refusal: "roster_not_agreed", max_bytes: 4e8, items: [] }),
}));
vi.mock("@/components/upload/upload-form", () => ({ UploadForm: () => null }));

import JoinPage from "../src/app/join/[token]/page";
import UploadPage from "../src/app/teams/[slug]/upload/page";
import Teams from "../src/app/teams/page";
import { RosterNames } from "../src/components/teams/roster-names";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");

describe("the roster in short", () => {
  const roster = async (agreed: (boolean | null | undefined)[], off: number[] = []) => {
    const names = ["Ash", "Brin", "Cole"];
    const members = agreed.map((a, i) => ({
      user_id: `${i}`,
      steam_id: `${i}`,
      display_name: names[i],
      roster: off.includes(i) ? null : "starter",
      agreed: a,
    }));
    const team = { slug: "northwind", members } as unknown as Team;
    return text(renderToStaticMarkup(await RosterNames({ team, meSteamId: "0" })));
  };

  beforeEach(() => {
    now.locale = "en";
  });

  it("names who does not count yet, to who may know", async () => {
    expect(await roster([true, false, true])).toContain(
      "Brin has not accepted the team's agreement yet and does not count.",
    );
    expect(await roster([true, false, false])).toContain("Brin and Cole have not accepted");
    now.locale = "fr";
    expect(await roster([true, false, false])).toContain(
      "Brin et Cole n'ont pas encore accepté l'accord de l'équipe et ne comptent pas.",
    );
  });

  it("says nothing when all agreed, or to who may not know", async () => {
    expect(await roster([true, true, true])).not.toContain("accepted");
    expect(await roster([null, undefined, null])).not.toContain("accepted");
  });

  it("leaves out who is not on it: a viewer never counted", async () => {
    expect(await roster([true, true, false], [2])).not.toContain("accepted");
  });
});

describe("a match sent before 3 of the roster agreed", () => {
  const page = async (...agreed: (boolean | null)[]) => {
    now.agreed = agreed;
    const params = Promise.resolve({ slug: "northwind" });
    const html = renderToStaticMarkup(await UploadPage({ params }));
    return { said: text(html), address: html.includes('value="/teams/northwind"') };
  };

  beforeEach(() => {
    now.locale = "en";
    now.signedIn = true;
  });

  it("says how many did, who is missing and where to send them", async () => {
    const two = await page(true, true, false, false);
    expect(two.said).toContain("2 of the 3 players needed have accepted the agreement");
    expect(two.said).toContain("Not accepted yet: P3 and P4.");
    expect(two.address).toBe(true);
    expect((await page(true, false, false)).said).toContain("1 of the 3 players needed has");
    expect((await page(false, false, false)).said).toContain("None of the 3 players needed has");
    now.locale = "fr";
    expect((await page(false, false, false)).said).toContain("Aucun des 3 joueurs qu'il faut n'a");
  });

  it("names nobody to who may not know", async () => {
    const { said, address } = await page(null, null, null);
    expect(said).toContain("Fewer than 3 players of the roster accepted the agreement");
    expect(said).not.toContain("P1");
    expect(address).toBe(false);
  });
});

describe("an invitation", () => {
  const page = async () => {
    const params = Promise.resolve({ token: "mock-valid-token" });
    // The text and the form are server components of their own: rendered as they come.
    const stream = await renderToReadableStream(
      await JoinPage({ params, searchParams: Promise.resolve({}) }),
    );
    await stream.allReady;
    return text((await new Response(stream).text()).replaceAll("<!-- -->", ""));
  };

  beforeEach(() => {
    now.locale = "en";
    now.signedIn = true;
    now.teams = [];
  });

  it("says the short text, what the full one holds, and how to refuse", async () => {
    const said = await page();
    expect(said).toContain("Its statistics may name you");
    expect(said).toContain("Read the full text The team sees · Its members also see ·");
    expect(said).toContain("No thanks");
    expect(said).toContain("Your refusal is not recorded, and the team is not told.");
  });

  it("promises nothing of a refusal to who may be in the team already", async () => {
    now.teams = [{ kind: "team", slug: "northwind", name: "Northwind" }];
    expect(await page()).not.toContain("not recorded");
  });
});

describe("a team left or deleted", () => {
  const page = async (done?: string) =>
    text(
      renderToStaticMarkup(await Teams({ searchParams: Promise.resolve(done ? { done } : {}) })),
    );

  beforeEach(() => {
    now.locale = "en";
    now.signedIn = true;
    now.teams = [];
  });

  it("is said, with what stays", async () => {
    now.teams = [{ kind: "team", slug: "ashgrove" }];
    expect(await page("deleted")).toContain(
      "The team is deleted Done. Your account is still there",
    );
    expect(await page("left")).toContain("You left the team Done. Your account is still there");
  });

  it("is never said to who is signed out, nor for any other word", async () => {
    await expect(page("anything")).rejects.toThrow("redirect /");
    now.teams = [{ kind: "team", slug: "ashgrove" }];
    await expect(page("anything")).rejects.toThrow("redirect /teams/ashgrove");
    await expect(page()).rejects.toThrow("redirect /teams/ashgrove");
    now.signedIn = false;
    await expect(page("deleted")).rejects.toThrow("redirect /");
  });
});
