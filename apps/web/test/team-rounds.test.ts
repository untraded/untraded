// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { BuyRow, BuyType, RoundFilters, TeamRoundList } from "@/lib/api";
import { shownText, translateRounds } from "@/lib/demo-review";
import {
  activeFilters,
  apiFilters,
  askNext,
  BUYS,
  countedIn,
  crossedBuys,
  NO_FILTERS,
  RADAR_SHOWS,
  type RadarShow,
  roundFiltersOf,
  roundKey,
  roundOfKey,
  roundsHref,
  SITUATIONS,
  showOf,
  viewOf,
  viewParams,
  without,
  withoutParams,
  withParams,
} from "@/lib/team-rounds";

const NONE: RoundFilters = {
  map: null,
  days: 30,
  type: "all",
  side: null,
  buy: null,
  enemyBuy: null,
  plant: null,
  situation: null,
  opening: null,
  result: null,
  tag: null,
};
const EVERY: RoundFilters = {
  map: "de_nuke",
  days: 365,
  type: "scrim",
  side: "T",
  buy: "full",
  enemyBuy: "force",
  plant: "any",
  situation: "3v2",
  opening: "won",
  result: "lost",
  tag: "B site & more",
};
const ID = "0f8b7c1e-0000-4000-8000-00000000000a";

describe("team rounds filters", () => {
  it("writes the filters in the address and reads them back", () => {
    expect(roundsHref("north-wind", NONE)).toBe("/teams/north-wind/rounds");
    const href = roundsHref("north-wind", EVERY);
    expect(href).toContain("enemy_buy=force");
    expect(href).toContain("tag=B+site+%26+more");
    const query = Object.fromEntries(new URL(href, "http://x").searchParams);
    expect(roundFiltersOf(query)).toEqual(EVERY);
  });

  it("leaves out what the API would refuse", () => {
    expect(roundFiltersOf({})).toEqual(NONE);
    // What a form sent without script leaves empty.
    expect(roundFiltersOf({ side: "", buy: "", plant: "", situation: "", tag: "" })).toEqual(NONE);
    expect(
      roundFiltersOf({
        map: "../x",
        days: "31",
        type: "premier",
        side: "t",
        buy: "rich",
        enemy_buy: "toString",
        plant: "C",
        situation: "3vs2",
        opening: "yes",
        result: "tie",
        tag: "a\u0000b",
      }),
    ).toEqual(NONE);
    expect(roundFiltersOf({ tag: "x".repeat(33) }).tag).toBeNull();
    // An address with a name twice gives an array.
    const twice = { side: ["T", "CT"], tag: ["a", "b"] } as unknown as { side: string };
    expect(roundFiltersOf(twice)).toEqual(NONE);
  });

  it("keeps the view beside the filters, the list left out", () => {
    expect(roundsHref("north-wind", NONE, "list")).toBe("/teams/north-wind/rounds");
    const href = roundsHref("north-wind", without(EVERY, "side"), "radar");
    const query = Object.fromEntries(new URL(href, "http://x").searchParams);
    expect(viewOf(query)).toBe("radar");
    expect(roundFiltersOf(query)).toEqual({ ...EVERY, side: null });
    for (const view of [undefined, "", "list", "RADAR", ["radar", "radar"]]) {
      expect(viewOf({ view } as { view?: string })).toBe("list");
    }
  });

  it("keeps what the radar shows, the positions left out", () => {
    const shown = (show: RadarShow, view: "list" | "radar" = "radar") =>
      roundsHref("nw", { map: "de_nuke" }, view, show);
    expect(shown("positions")).toBe("/teams/nw/rounds?map=de_nuke&view=radar");
    expect(shown("flash")).toBe("/teams/nw/rounds?map=de_nuke&view=radar&show=flash");
    // The list has nothing of it.
    expect(shown("flash", "list")).toBe("/teams/nw/rounds?map=de_nuke");
    for (const show of RADAR_SHOWS) {
      const { searchParams } = new URL(shown(show), "http://x");
      expect(showOf(Object.fromEntries(searchParams))).toBe(show);
      // As the form of filters carries it.
      expect(showOf(viewParams("radar", show))).toBe(show);
    }
    for (const show of [undefined, "", "KILLS", "grenades", ["kills", "kills"]]) {
      expect(showOf({ show } as { show?: string })).toBe("positions");
    }
    expect(viewParams("list", "kills")).toEqual({});
  });

  it("changes one part and keeps the others", () => {
    const at = "?map=de_nuke&view=radar&show=flash&offset=50";
    expect(withParams(at, { side: "CT", offset: null })).toBe(
      "?map=de_nuke&view=radar&show=flash&side=CT",
    );
    // What is asked next starts from there: the filter is not lost.
    expect(withParams(withParams("?map=de_nuke", { side: "T" }), { show: "kills" })).toBe(
      "?map=de_nuke&side=T&show=kills",
    );
    expect(withParams("?show=kills", { show: null, side: null })).toBe("");
    expect(withParams("", { tag: "a b&c" })).toBe("?tag=a+b%26c");
  });

  it("adds what is asked for to what was just before, whichever comes first", () => {
    const shown = "/teams/nw/rounds?map=de_nuke&view=radar&offset=50";
    const link = { side: "CT", offset: null };
    const button = { view: "radar", show: "kills" };
    const first = askNext(askNext(null, shown, link, true), shown, button, false);
    expect(first.href).toBe("/teams/nw/rounds?map=de_nuke&view=radar&side=CT&show=kills");
    const second = askNext(askNext(null, shown, button, false), shown, link, true);
    expect(second.href).toBe("/teams/nw/rounds?map=de_nuke&view=radar&show=kills&side=CT");
    // The page the link left stays in the history, even when a button takes over.
    expect([first.push, second.push]).toEqual([true, true]);
    expect(askNext(askNext(null, shown, button, false), shown, button, false).push).toBe(false);
  });

  it("gives up what was asked for from another address", () => {
    const pending = askNext(null, "/r?map=de_nuke", { show: "kills" }, true);
    // The way back was used since: the page asked for is not on its way any more.
    expect(askNext(pending, "/r?map=de_dust2", { side: "T" }, false)).toEqual({
      from: "/r?map=de_dust2",
      href: "/r?map=de_dust2&side=T",
      push: false,
    });
    expect(askNext(pending, "/r", { side: null }, false).href).toBe("/r");
    expect(askNext(pending, "/r?map=de_nuke", { side: "T" }, false).href).toBe(
      "/r?map=de_nuke&show=kills&side=T",
    );
  });

  it("takes filters off by their name in the address, the view staying", () => {
    expect(withoutParams("enemyBuy")).toEqual({ enemy_buy: null, offset: null });
    expect(withoutParams("map")).toEqual({ map: null, offset: null });
    const { search } = new URL(roundsHref("nw", EVERY, "radar", "kills"), "http://x");
    for (const key of activeFilters(EVERY)) {
      const left = Object.fromEntries(new URLSearchParams(withParams(search, withoutParams(key))));
      expect(roundFiltersOf(left)).toEqual(without(EVERY, key));
    }
    expect(withParams(`${search}&offset=50`, NO_FILTERS)).toBe("?days=365&view=radar&show=kills");
  });

  it("asks the API for every filter, the period and the type always", () => {
    expect(apiFilters(NONE).toString()).toBe("days=30&type=all");
    expect(roundFiltersOf(Object.fromEntries(apiFilters(EVERY)))).toEqual(EVERY);
  });

  it("takes one filter off, the period staying", () => {
    expect(activeFilters(NONE)).toEqual([]);
    expect(activeFilters({ ...NONE, days: 90 })).toEqual([]);
    expect(activeFilters(EVERY)).toHaveLength(10);
    expect(without(EVERY, "type").type).toBe("all");
    expect(without(EVERY, "side")).toEqual({ ...EVERY, side: null });
    let left = EVERY;
    for (const key of activeFilters(EVERY)) left = without(left, key);
    expect(left).toEqual({ ...NONE, days: 365 });
  });

  it("offers each situation once, by who has the players", () => {
    const { more, even, fewer } = SITUATIONS;
    expect(new Set([...more, ...even, ...fewer]).size).toBe(25);
    expect(more).toContain("3v2");
    expect(even).toEqual(["5v5", "4v4", "3v3", "2v2", "1v1"]);
    expect(fewer).toContain("2v3");
  });
});

describe("the lists the stats open on", () => {
  // The same table as `numbers` in `apps/api/tests/test_team_rounds.py`, which holds each list
  // to its number.
  it("keep the selection of the stats and add what the number is about", () => {
    const all = countedIn("nw", { map: null, days: 90, type: "official" });
    expect(all({})).toBe("/teams/nw/rounds?days=90&type=official");
    expect(all({ map: "de_nuke", side: "T", plant: "none" })).toBe(
      "/teams/nw/rounds?map=de_nuke&days=90&type=official&side=T&plant=none",
    );
    const one = countedIn("nw", { map: "de_nuke", days: 30, type: "all" });
    expect(one({ side: "CT", situation: "2v3" })).toBe(
      "/teams/nw/rounds?map=de_nuke&side=CT&situation=2v3",
    );
    expect(one({ buy: "eco", enemyBuy: "full" })).toBe(
      "/teams/nw/rounds?map=de_nuke&buy=eco&enemy_buy=full",
    );
    // The page would drop this map and list every other one: no link.
    expect(all({ map: "workshop/123/de_Nuke", side: "T" })).toBeNull();
  });
});

describe("our buys against theirs", () => {
  const row = (buy: BuyType, met: Partial<Record<BuyType, number>>): BuyRow => ({
    buy,
    rounds: 9,
    won: 1,
    against: BUYS.map((b) => ({ buy: b, rounds: met[b] ?? 0, won: 0 })),
  });

  it("leaves out the buys that never met another", () => {
    expect(crossedBuys([row("pistol", { pistol: 8 }), row("full", { eco: 2, full: 5 })])).toEqual([
      "eco",
      "full",
    ]);
    expect(crossedBuys([row("pistol", { pistol: 8 })])).toEqual([]);
    expect(crossedBuys([row("pistol", { force: 1 })])).toEqual(["pistol", "force"]);
  });

  it("has no table with an older API", () => {
    expect(crossedBuys([{ buy: "full", rounds: 3, won: 1 }])).toEqual([]);
  });
});

describe("a ticked round", () => {
  it("goes through the form and back", () => {
    expect(roundOfKey(roundKey({ match_id: ID, round: 12 }))).toEqual({ match_id: ID, round: 12 });
    for (const bad of ["", ID, `${ID}:0`, `${ID}:100`, `../${ID}:1`, `${ID}:1/x`]) {
      expect(roundOfKey(bad)).toBeNull();
    }
  });
});

describe("the demo's tags", () => {
  it("read in the page's language, the others as written", () => {
    const texts = { Retake: "Reprise" };
    const list = { items: [{ tags: ["Retake", "x"] }] } as unknown as TeamRoundList;
    expect(translateRounds(list, texts).items[0]?.tags).toEqual(["Reprise", "x"]);
    expect(translateRounds(list, null)).toBe(list);
    expect(shownText("Retake", null)).toBe("Retake");
  });
});
