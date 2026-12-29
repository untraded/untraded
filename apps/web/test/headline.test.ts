// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import fr from "../messages/fr.json";
import { headline, headlineSize } from "../src/lib/headline";

describe("headline", () => {
  it("parts what happened from what to do", () => {
    expect(headline("9 deaths without a trade. Play close enough to a teammate.")).toEqual({
      fact: "9 deaths without a trade.",
      rest: "Play close enough to a teammate.",
    });
  });

  it("cuts at a colon before the full stop, and starts the rest as a sentence", () => {
    expect(headline("5 occasions manquées : conversion 12 %, contre 24 %.")).toEqual({
      fact: "5 occasions manquées",
      rest: "Conversion 12\u00a0%, contre 24\u00a0%.",
    });
    expect(headline("9 untraded deaths: 0.41 per round, against 0.29.").rest).toBe(
      "0.41 per round, against 0.29.",
    );
  });

  it("leaves a colon of the advice, and a time, where they are", () => {
    expect(headline("Lost at 1:30 again. Wait: they push.")).toEqual({
      fact: "Lost at 1:30 again.",
      rest: "Wait: they push.",
    });
  });

  it("keeps a sentence alone whole", () => {
    expect(headline("4 deaths at the same spot (B site, Nuke, T), 11 over the period.")).toEqual({
      fact: "4 deaths at the same spot (B site, Nuke, T), 11 over the period.",
      rest: null,
    });
  });

  it("gives every rule a fact that holds on the first screen, in both languages and tones", () => {
    const args = {
      events: 12,
      session: "0,41",
      reference: "0,29",
      zone: "BombsiteB",
      map: "Overpass",
      side: "CT",
      history: 11,
    };
    for (const [locale, messages] of [
      ["en", en],
      ["fr", fr],
    ] as const) {
      const t = createTranslator({ locale, messages, namespace: "advice.rules" });
      const rules = Object.entries(messages.advice.rules).flatMap(([family, found]) =>
        Object.keys(found).map((rule) => `${family}.${rule}`),
      );
      expect(rules.length).toBeGreaterThan(10);
      for (const rule of rules) {
        for (const tone of ["coach", "analyst"]) {
          // biome-ignore lint/suspicious/noExplicitAny: a key picked at run time.
          const { fact } = headline(t(`${rule}.${tone}` as any, args as any));
          expect(fact.length, `${locale} ${rule} ${tone}`).toBeGreaterThan(5);
          expect(fact.length, `${locale} ${rule} ${tone}`).toBeLessThan(110);
        }
      }
    }
  });
});

describe("headlineSize", () => {
  it("is smaller for a longer fact", () => {
    expect(headlineSize("9 morts sans trade.")).toBe("large");
    expect(headlineSize("Tu as perdu 9 duels d'ouverture.")).toBe("medium");
    expect(headlineSize("8 fois, tu as vu ton adversaire et tu es mort sans le toucher.")).toBe(
      "small",
    );
  });
});
