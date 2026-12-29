// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The first screen of a team's home, rendered: it always says how many matches wait for their
// numbers, whatever it found.
import { createTranslator } from "next-intl";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import type { TeamFinding, TeamFindings } from "../src/lib/api";

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages: english, namespace }),
  getLocale: async () => "en",
}));
vi.mock("@/components/climate", () => ({ Climate: () => null }));

const { HomeFindings } = await import("../src/components/teams/findings");

const FINDING: TeamFinding = {
  kind: "side",
  map: "de_nuke",
  side: "T",
  site: null,
  rounds: 40,
  won: 10,
  matches: 5,
  against: "same_kind",
  others_rounds: 50,
  others_won: 30,
  gap: [-0.5, -0.1],
};
const FINDINGS: TeamFindings = {
  map: null,
  days: 90,
  type: "all",
  matches: 9,
  rounds: 200,
  pending: 2,
  compared: 6,
  work: [],
  strengths: [],
  closest: null,
  min_rounds: 20,
  min_matches: 3,
  margin: 0.05,
};
const PENDING = createTranslator({ locale: "en", messages: english, namespace: "teamStats" })(
  "pending",
  { count: 2 },
);

async function html(findings: TeamFindings): Promise<string> {
  const { prelude } = await prerender(
    await HomeFindings({
      slug: "crew",
      findings,
      sends: false,
      above: null,
      map: null,
      theme: "dark",
    }),
  );
  return (await new Response(prelude).text()).replaceAll("&#x27;", "'").replaceAll("<!-- -->", "");
}

describe("a team's home", () => {
  it.each([
    ["something to work on", { work: [FINDING] }],
    ["only strengths", { strengths: [FINDING] }],
    ["nothing beyond chance", {}],
    ["too few rounds", { compared: 0 }],
  ])("says once how many matches are being analysed, with %s", async (_, found) => {
    expect((await html({ ...FINDINGS, ...found })).split(PENDING)).toHaveLength(2);
    expect(await html({ ...FINDINGS, ...found, pending: 0 })).not.toContain(PENDING);
  });
});
