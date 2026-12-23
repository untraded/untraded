// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { agreedToAnother, consentItems, consentSections } from "../src/lib/consent";

const SITE = { hosting: "Falkenstein", retentionDays: 7 };

describe("consentItems", () => {
  it("shows each line once, and the variant the site's settings choose", () => {
    for (const { consent } of [english, french]) {
      const { s4, s5 } = consent.v3;
      expect(consentItems(s4, SITE).at(-1)).toBe("i7");
      expect(consentItems(s4, { ...SITE, hosting: null }).at(-1)).toBe("i7Unknown");
      expect(consentItems(s5, SITE)).toEqual(["i1", "i2", "i3", "i4"]);
      expect(consentItems(s5, { ...SITE, retentionDays: 0 })[0]).toBe("i1Parsed");
      expect(consentItems(s5, { ...SITE, retentionDays: null })[0]).toBe("i1Kept");
    }
  });

  it("keeps the variants of the texts agreed to before", () => {
    for (const { v1, v2 } of [english.consent, french.consent]) {
      for (const text of [v1, v2]) {
        expect(consentItems(text.s3, { ...SITE, hosting: null })).toEqual([
          "i1",
          "i2",
          "i3",
          "i4Unknown",
        ]);
        expect(consentItems(text.s4, { ...SITE, retentionDays: null })[0]).toBe("i1Kept");
        expect(consentItems(text.s4, { ...SITE, retentionDays: 0 })[0]).toBe("i1Parsed");
      }
    }
  });
});

describe("consent texts", () => {
  it("hold seven sections, then the player's agreement", () => {
    for (const { consent } of [english, french]) {
      for (const text of Object.values(consent)) {
        expect(consentSections(text)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
        expect(text.agree).toMatch(/^8\. /);
      }
    }
  });

  it("number their items without a gap, in the order they show", () => {
    for (const { consent } of [english, french]) {
      for (const text of Object.values(consent)) {
        for (const section of [text.s1, text.s2, text.s3, text.s4, text.s5]) {
          const items = consentItems(section, SITE);
          expect(items).toEqual(items.map((_, index) => `i${index + 1}`));
        }
      }
    }
  });

  it("say what changed in four lines at most", () => {
    for (const { consent } of [english, french]) {
      expect(Object.keys(consent.v3.news).length).toBeLessThanOrEqual(4);
    }
  });

  it("fill in every line of the current text", () => {
    const values = {
      operator: "Ada",
      email: "ada@example.org",
      hosting: "Falkenstein",
      days: 1,
      b: (chunks: string) => chunks,
    };
    for (const [locale, messages] of [
      ["en", english],
      ["fr", french],
    ] as const) {
      const t = createTranslator({ locale, messages, namespace: "consent.v3" });
      const markup = t.markup as unknown as (key: string, values: object) => string;
      const lines = (tree: object, path = ""): string[] =>
        Object.entries(tree).flatMap(([key, value]) =>
          typeof value === "string" ? [`${path}${key}`] : lines(value, `${path}${key}.`),
        );
      for (const line of lines(messages.consent.v3)) {
        // The boxes and what changed only get the bold: no setting can be named in them.
        const given = /^(box\d|news\.)/.test(line) ? { b: values.b } : values;
        expect(markup(line, given)).not.toMatch(/[{}<>]|consent\.v3/);
      }
    }
  });
});

describe("agreedToAnother", () => {
  const given = {
    text_version: "2",
    analysis: true,
    research_corpus: false,
    recorded_at: "2026-10-27T10:00:00Z",
  };

  it("is for a player whose agreement stands, to an earlier text", () => {
    expect(agreedToAnother({ consent: given, consent_version: "3" })).toBe(true);
    expect(agreedToAnother({ consent: given, consent_version: "2" })).toBe(false);
  });

  it("is not for a new player, one who withdrew, or the public demo", () => {
    expect(agreedToAnother({ consent: null, consent_version: "3" })).toBe(false);
    const withdrawn = { ...given, analysis: false };
    expect(agreedToAnother({ consent: withdrawn, consent_version: "3" })).toBe(false);
    expect(agreedToAnother({ consent: given, consent_version: "3", demo: true })).toBe(false);
  });
});
