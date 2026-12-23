// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import {
  isFiltered,
  mapChoices,
  matchFilters,
  matchListHref,
  modeChoices,
} from "@/lib/match-filters";
import { pageHref } from "@/lib/paging";
import en from "../messages/en.json";
import fr from "../messages/fr.json";

describe("matchFilters", () => {
  it("reads the filters of the address", () => {
    expect(matchFilters({})).toEqual({ mode: null, map: null });
    expect(matchFilters({ mode: "faceit", map: "de_nuke", offset: "30" })).toEqual({
      mode: "faceit",
      map: "de_nuke",
    });
  });

  it("drops what the API would refuse, so that a mistyped address still opens the list", () => {
    for (const query of [
      { mode: "wingman", map: "DE_NUKE" },
      { mode: "FACEIT", map: "../x" },
      { mode: "", map: "" },
      { mode: ["faceit", "esea"], map: ["de_nuke", "de_train"] },
      { map: "x".repeat(41) },
    ]) {
      const filters = matchFilters(query);
      expect(filters).toEqual({ mode: null, map: null });
      expect(isFiltered(filters)).toBe(false);
    }
  });
});

describe("matchListHref", () => {
  it("writes the filters, those not set left out", () => {
    expect(matchListHref("/matches", { mode: null, map: null })).toBe("/matches");
    expect(matchListHref("/matches", { mode: "esea", map: null })).toBe("/matches?mode=esea");
    expect(matchListHref("/teams/north/matches", { mode: "faceit", map: "de_nuke" })).toBe(
      "/teams/north/matches?mode=faceit&map=de_nuke",
    );
  });

  it("is what the pager's links start from", () => {
    const base = matchListHref("/matches", { mode: "faceit", map: "de_nuke" });
    expect(pageHref(base, 30)).toBe("/matches?mode=faceit&map=de_nuke&offset=30");
    expect(pageHref(base, 0)).toBe(base);
    expect(pageHref("/sessions", 20)).toBe("/sessions?offset=20");
  });
});

describe("the choices of a filter", () => {
  it("offers nothing when there is nothing to choose between", () => {
    expect(modeChoices([], null)).toEqual([]);
    expect(modeChoices(["premier"], null)).toEqual([]);
    expect(modeChoices(["premier"], "premier")).toEqual([]);
    expect(mapChoices(["de_nuke"], null)).toEqual([]);
  });

  it("always lets a chosen map be dropped, even when the mode holds no other", () => {
    expect(mapChoices(["de_nuke"], "de_nuke")).toEqual(["de_nuke"]);
    expect(mapChoices([], "de_nuke")).toEqual(["de_nuke"]);
  });

  it("keeps the value chosen among the choices, in its place, even without a match", () => {
    expect(modeChoices(["premier", "scrim"], "faceit")).toEqual(["premier", "faceit", "scrim"]);
    expect(modeChoices(["premier", "faceit"], "faceit")).toEqual(["premier", "faceit"]);
    expect(mapChoices(["de_anubis", "de_nuke"], "de_mirage")).toEqual([
      "de_anubis",
      "de_mirage",
      "de_nuke",
    ]);
  });
});

describe("the count of a filtered list", () => {
  const text = (locale: "fr" | "en") =>
    createTranslator({ locale, messages: { en, fr }[locale], namespace: "matchFilters" });

  it("names the filters, with or without a match", () => {
    const [french, english] = [text("fr"), text("en")];
    const both = { mode: "FACEIT", map: "Nuke" };
    expect(french("noneBoth", both)).toBe("Aucun match FACEIT sur Nuke");
    expect(french("countBoth", { count: 1, ...both })).toBe("1 match FACEIT sur Nuke");
    expect(french("countMode", { count: 12, mode: "FACEIT" })).toBe("12 matchs FACEIT");
    expect(english("noneBoth", both)).toBe("No FACEIT match on Nuke");
    expect(english("countBoth", { count: 2, ...both })).toBe("2 FACEIT matches on Nuke");
    expect(english("countMode", { count: 1, mode: "FACEIT" })).toBe("1 FACEIT match");
    expect(english("countMap", { count: 3, map: "Nuke" })).toBe("3 matches on Nuke");
    expect(english("count", { count: 60 })).toBe("60 matches");
  });
});
