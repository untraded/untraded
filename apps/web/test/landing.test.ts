// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { LOCALES } from "../src/i18n/locale";
import {
  betaNote,
  SAMPLE,
  SHOTS,
  type ShotName,
  sampleFacts,
  sampleHalves,
  shotFile,
  shotSources,
} from "../src/lib/landing";

const PUBLIC = fileURLToPath(new URL("../public", import.meta.url));

/** The size a WebP file declares (lossy, lossless or extended). */
function webpSize(file: Buffer): { width: number; height: number } {
  const kind = file.toString("latin1", 12, 16);
  if (kind === "VP8X") {
    return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 };
  }
  if (kind === "VP8L") {
    const bits = file.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff };
}

describe("the example priority", () => {
  it("is a match that can be played: twelve rounds a side, over at thirteen", () => {
    const [first = [], second = []] = sampleHalves();
    expect(first).toHaveLength(12);
    expect(new Set(first.map((r) => r.side))).toEqual(new Set(["CT"]));
    expect(new Set(second.map((r) => r.side))).toEqual(new Set(["T"]));
    const { wins, losses } = sampleFacts();
    expect(Math.max(wins, losses)).toBe(13);
    expect(Math.min(wins, losses)).toBeLessThan(12);
    // The winners take the last round.
    expect(second.at(-1)?.won).toBe(wins > losses);
  });

  it("says what its rounds say", () => {
    const facts = sampleFacts();
    expect(facts.events).toBe(SAMPLE.marked.length);
    expect(facts.lost).toBe(7);
    expect(facts.perRound).toBeCloseTo(0.41, 2);
    expect(facts.perRound).toBeGreaterThan(SAMPLE.reference);
  });

  it("uses the report's own words", () => {
    for (const messages of [english, french]) {
      expect(messages.advice.rules.trade.untraded_deaths.coach).toContain("{events}");
      expect(messages.actions.adjust.trade_distance.how).toBeTruthy();
    }
    expect(SAMPLE.rule).toBe("trade.untraded_deaths");
    expect(SAMPLE.action).toBe("adjust.trade_distance");
  });
});

describe("the screenshots", () => {
  const names = Object.keys(SHOTS) as ShotName[];

  it("exist in every language and theme, at the size the page keeps for them", () => {
    for (const name of names) {
      for (const locale of LOCALES) {
        for (const theme of ["light", "dark"] as const) {
          const file = shotFile(name, locale, theme);
          const bytes = readFileSync(`${PUBLIC}${file}`);
          expect({ file, ...webpSize(bytes) }).toEqual({
            file,
            width: SHOTS[name].width,
            height: SHOTS[name].height[locale],
          });
          expect(bytes.length, file).toBeLessThan(80 * 1024);
        }
      }
    }
  });

  it("leave no file nobody shows", () => {
    expect(readdirSync(`${PUBLIC}/showcase`)).toHaveLength(names.length * LOCALES.length * 2);
  });

  it("follow the theme the visitor chose, else the system's", () => {
    expect(shotSources("viewer", "fr", "dark")).toEqual({
      src: "/showcase/viewer-fr-dark.webp",
      dark: null,
    });
    expect(shotSources("viewer", "en", "light").src).toBe("/showcase/viewer-en-light.webp");
    expect(shotSources("rating", "en", "system")).toEqual({
      src: "/showcase/rating-en-light.webp",
      dark: "/showcase/rating-en-dark.webp",
    });
  });
});

describe("betaNote", () => {
  const cases = [
    [{ mode: "invite", full: false }, true, "betaNote"],
    [{ mode: "invite", full: false }, false, "betaOnly"],
    [{ mode: "open", full: false }, true, "betaOpenNote"],
    [{ mode: "open", full: false }, false, "betaOpen"],
    [{ mode: "open", full: true }, true, "betaFullNote"],
    [{ mode: "open", full: true }, false, "betaFull"],
  ] as const;

  it.each(cases)("%o with the demo %s: %s", (signup, demo, key) => {
    expect(betaNote(signup, demo)).toBe(key);
    expect(english.landing[key]).toBeTruthy();
    expect(french.landing[key]).toBeTruthy();
  });
});
