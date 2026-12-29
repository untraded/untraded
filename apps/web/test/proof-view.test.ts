// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { captionOf } from "../src/components/relief-proof-live";
import { aboutDistance, isDrawn, lineMate, lineMetres } from "../src/lib/proof-view";
import type { ReliefRound } from "../src/lib/relief/round";

describe("lineMetres", () => {
  const round = (kind: string, metres?: number) =>
    ({
      moment: { kind },
      death: { mate: metres === undefined ? null : { metres } },
    }) as unknown as ReliefRound;

  it("is what the picture writes, and nothing without a line", () => {
    expect(lineMetres(round("death", 49.8))).toBe(49);
    expect(lineMetres(round("death"))).toBeNull();
    expect(lineMetres(round("tick", 49.8))).toBeNull();
    expect(lineMetres({ moment: { kind: "tick" }, death: null } as ReliefRound)).toBeNull();
  });
});

describe("the caption of a line", () => {
  const death = (full: boolean) =>
    ({ death: { full, mate: { name: "Kest$&rel" } } }) as unknown as ReliefRound;

  it("speaks of the closest teammate, or names the one the replay knows", () => {
    expect(lineMate(death(true))).toBeNull();
    expect(lineMate(death(false))).toBe("Kest$&rel");
    expect(lineMate({ death: null })).toBeNull();
    const said = (messages: typeof french, full: boolean) =>
      captionOf(messages.advice.proof, { metres: 50, mate: lineMate(death(full)) })
        .replaceAll("\u00a0", " ")
        .replace("{map}, round {round}", "Cache");
    expect(said(french, true)).toBe("Cache : ton coéquipier le plus proche est à 50 m");
    expect(said(french, false)).toBe("Cache : Kest$&rel est à 50 m");
    expect(said(english as unknown as typeof french, true)).toBe(
      "Cache: your closest teammate is 50 m away",
    );
    expect(said(english as unknown as typeof french, false)).toBe("Cache: Kest$&rel is 50 m away");
  });
});

describe("what can be shown", () => {
  it("draws the line for the deaths far from a teammate only", () => {
    expect(aboutDistance("trade.untraded_deaths")).toBe(true);
    expect(aboutDistance("util.team_flashes")).toBe(false);
  });

  it("knows the maps we have drawn", () => {
    expect(isDrawn("de_nuke")).toBe(true);
    expect(isDrawn("cs_office")).toBe(false);
    expect(isDrawn(null)).toBe(false);
  });
});
