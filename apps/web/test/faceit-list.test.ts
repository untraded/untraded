// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The FACEIT matches of the upload page: their place is kept while they are on their way, so the form
// below does not move when they come; a short answer takes its own height. Then the way to import:
// the button, the steps, or what to do without the extension in this browser.

import { createTranslator } from "next-intl";
import { type ComponentProps, createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { FaceitMatches, UploadList } from "@/lib/api";
import type { PluralLabel } from "@/lib/format";
import messages from "../messages/en.json";

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "faceit") =>
    createTranslator({ locale: "en", messages, namespace }),
  getLocale: async () => "en",
  getTimeZone: async () => "UTC",
}));
vi.mock("@/components/extension/setup-labels", () => ({ setUpLabels: async () => ({}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const { FaceitPanel } = await import("@/components/upload/faceit-panel");
const { FaceitMatchesPanel } = await import("@/components/upload/faceit-list");

type Props = ComponentProps<typeof FaceitMatchesPanel>;
const text = messages.faceit;
const PLACE = "min-h-[calc(var(--row)*3+2.625rem)]";

async function html(element: Parameters<typeof prerender>[0]): Promise<string> {
  const { prelude } = await prerender(element);
  // As React writes the apostrophes of a text.
  return (await new Response(prelude as ReadableStream).text()).replaceAll("&#x27;", "'");
}
const opened = (refusal: UploadList["refusal"]) =>
  html(
    createElement(FaceitPanel, {
      extension: {
        enabled: true,
        linked_at: "2026-12-20T20:00:00Z",
        last_used_at: null,
        install: { firefox: null, chrome: null },
      },
      uploads: { items: [], refusal, max_bytes: 1 },
      secondary: false,
      account: "me",
    }),
  );
/** The extension in this browser, and the page able to start the import. */
const READY: Pick<Props, "here" | "start"> = {
  here: {
    browser: { family: "firefox", name: "Firefox", mobile: false },
    unsure: false,
    absent: false,
    installs: true,
  },
  start: { button: true, links: false, state: "idle", moved: false },
};
const answered = (list: FaceitMatches | null, props: Partial<Props> = {}) =>
  html(
    createElement(FaceitMatchesPanel, {
      list,
      loading: list === null,
      said: null,
      uploadsOff: false,
      ...READY,
      start: { ...READY.start, button: Boolean(list?.items.length) },
      secondary: false,
      locale: "en",
      timeZone: "UTC",
      labels: {
        ...text,
        start: { ...text.start, link: text.link },
        otherRefusal: text.refusals.other,
        count: text.count as PluralLabel,
        more: text.more as PluralLabel,
        mapsLeft: text.mapsLeft as PluralLabel,
      },
      skeleton: "…",
      stepsSkeleton: "……",
      onStart: () => {},
      onRetry: () => {},
      ...props,
    }),
  );
const matches = (count: number): FaceitMatches => ({
  faceit: "ok",
  refusal: null,
  items: Array.from({ length: count }, (_, n) => ({
    faceit_id: `1-${n}`,
    url: `https://www.faceit.com/en/cs2/room/1-${n}`,
    finished_at: "2026-12-20T20:00:00Z",
    map: null,
  })),
});
const none = (faceit: FaceitMatches["faceit"], refusal: FaceitMatches["refusal"] = null) => ({
  faceit,
  refusal,
  items: [],
});

describe("the page's first HTML", () => {
  it("keeps the matches' place, over a refusal the page gives above too", async () => {
    for (const refusal of [null, "quota"] as const) {
      const page = await opened(refusal);
      expect(page).toContain(PLACE);
      expect(page.match(/min-h-\(--row\)/g)).toHaveLength(3);
    }
  });

  it("says that the list needs JavaScript, and shows no placeholder without it", async () => {
    const page = await opened(null);
    expect(page).toMatch(new RegExp(`<noscript[^>]*><p[^>]*>${text.noScript}</p></noscript>`));
    // The steps', the three rows' and the hidden "Looking for…".
    expect(page.match(/\[@media\(scripting:none\)\]:hidden/g)).toHaveLength(5);
    expect(await answered(matches(2))).not.toContain("<noscript");
  });

  it("waits for nothing when the refusal says it all", async () => {
    const page = await opened("consent");
    expect(page).toContain(text.refusals.consent);
    expect(page).not.toContain(PLACE);
  });
});

describe("an answer", () => {
  it.each<[string, FaceitMatches, string]>([
    ["nothing left", matches(0), text.nothing],
    ["one match", matches(1), "1 match"],
    ["many matches", matches(64), "61 more matches"],
    ["FACEIT silent", none("unavailable"), text.answers.unavailable],
    ["a refusal come meanwhile", { ...matches(2), refusal: "quota" }, text.refusals.quota],
    ["no key here", none("off"), text.answers.off],
    ["no FACEIT account", none("not_found"), text.answers.not_found],
    ["the consent gone meanwhile", none("off", "consent"), text.refusals.consent],
  ])("%s: leaves no empty place over the form", async (_name, list, said) => {
    const page = await answered(list);
    expect(page).toContain(said);
    expect(page).not.toContain(PLACE);
    expect(page).not.toContain("…</div>");
  });

  it("keeps the page's refusal when the API does not answer", async () => {
    const page = await answered(none("unavailable"), { said: "consent" });
    expect(page).toContain(text.refusals.consent);
    expect(page).not.toContain(text.answers.unavailable);
  });

  it("shows three matches at once and folds the others", async () => {
    const [shown = "", folded = ""] = (await answered(matches(8))).split("<details");
    expect(shown.match(/<li/g)).toHaveLength(3);
    expect(folded.match(/<li/g)).toHaveLength(5);
    expect(await answered(matches(3))).not.toContain("<details");
  });
});

describe("the way to import", () => {
  const steps = { ...READY.start, button: false, links: true };

  it("is one button where the extension lets the page start it, without a link per match", async () => {
    const page = await answered(matches(2));
    expect(page).toContain(`${text.start.button}</button>`);
    expect(page).not.toContain("faceit.com");
    expect(page).not.toContain(text.steps.watch);
  });

  it("is the steps with an older extension, each match with its page", async () => {
    const page = await answered(matches(2), { start: steps });
    expect(page).toContain(text.steps.firefox);
    expect(page).toContain(text.steps.watch);
    expect(page.match(/faceit\.com/g)).toHaveLength(2);
    expect(page).not.toContain(text.start.button);
  });

  it("is another browser, or the file, where the extension is absent", async () => {
    const absent = { here: { ...READY.here, absent: true }, start: steps };
    const page = await answered(matches(2), absent);
    expect(page).toContain(text.absent);
    expect(page).toContain(text.absentFile);
    expect(page).toContain(`${text.setUp}</a>`);
    expect(await answered(matches(2), { ...absent, uploadsOff: true })).not.toContain(
      text.absentFile,
    );
  });

  it("waits for the extension to answer", async () => {
    const page = await answered(matches(2), {
      here: { ...READY.here, unsure: true },
      start: steps,
    });
    expect(page).toContain("……");
    expect(page).not.toContain(text.steps.watch);
    expect(page).not.toContain("faceit.com");
  });

  it("goes under a refusal, and its button stays for the import under way", async () => {
    const quota: FaceitMatches = { ...matches(2), refusal: "quota" };
    const page = await answered(quota);
    expect(page).toContain(text.start.shows);
    expect(page).not.toContain(text.start.next);
    expect(await answered(quota, { start: steps })).not.toContain(text.steps.watch);
  });
});
