// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { bound, boundAll } from "../src/lib/punctuation";

describe("French punctuation", () => {
  it("keeps to its word, and the opening quote to the next", () => {
    expect(bound("62 % : « trade » ?")).toBe("62\u00a0%\u00a0: «\u00a0trade\u00a0»\u00a0?");
    expect(bound("Join the beta: 50%")).toBe("Join the beta: 50%");
  });

  it("is bound in every French message, whose arguments stay", () => {
    const text = JSON.stringify(boundAll(french));
    expect(text).not.toMatch(/ [:;?!%»]/);
    expect(text.replaceAll("\u00a0", " ")).toBe(JSON.stringify(french).replaceAll("\u00a0", " "));
  });

  it("never parts a number from its unit, in either language", () => {
    expect(bound("est à {metres} m, à 5 s.")).toBe("est à {metres}\u00a0m, à 5\u00a0s.");
    // Words that begin as a unit does stay as they are.
    const words = "{name} s'aveugle, {count} mètres, 3 matchs, {a} m1";
    expect(bound(words)).toBe(words);
    for (const messages of [french, english]) {
      expect(JSON.stringify(boundAll(messages))).not.toMatch(
        /[\d}] (m|ms|s|min|h|pts)(?![\p{L}\d'’])/u,
      );
    }
    const text = JSON.stringify(boundAll(english));
    expect(text.replaceAll("\u00a0", " ")).toBe(JSON.stringify(english).replaceAll("\u00a0", " "));
  });

  it("has no space before a percent sign in English", () => {
    expect(JSON.stringify(english)).not.toMatch(/[\d}] %/);
  });
});
