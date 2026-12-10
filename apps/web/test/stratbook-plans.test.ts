// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import type { Exec, Strat } from "../src/lib/api";
import { STRAT_KINDS } from "../src/lib/stratbook";
import {
  cleanNotes,
  execWithClip,
  filterExecs,
  filterStrats,
  GAME_ROLES,
  knownExecs,
  knownStrats,
  PLAN_DONE,
  PLAN_ERRORS,
  type PlanFields,
  planError,
  planErrorField,
  planNoticeParam,
  planType,
  playerChoices,
  readExec,
  readStrat,
  readWho,
  shownPlanNotice,
  stratWithClip,
  whoValue,
} from "../src/lib/stratbook-plans";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const fields = (change: Partial<PlanFields> = {}): PlanFields => ({
  map: "de_mirage",
  side: "T",
  site: "A",
  kind: "default",
  title: "  A  execute ",
  timing: " 1:15 ",
  notes: "",
  tags: "",
  video_url: "",
  rows: "[]",
  steps: "[]",
  ...change,
});
const rows = (...list: { who?: string; text?: string; lineup?: string }[]) =>
  JSON.stringify(list.map((row) => ({ who: "", text: "", lineup: "", ...row })));

describe("who a row is for", () => {
  it("goes to a form's value and back", () => {
    expect(whoValue(null)).toBe("");
    expect(whoValue({ kind: "role", role: "igl" })).toBe("role:igl");
    expect(whoValue({ kind: "player", user_id: ID, name: "Brindle" })).toBe(`player:${ID}`);
    expect(readWho("")).toBeNull();
    expect(readWho("role:awp")).toEqual({ kind: "role", role: "awp" });
    expect(readWho(`player:${ID.toUpperCase()}`)).toEqual({ kind: "player", user_id: ID });
  });

  it("refuses a role or a player that is not one", () => {
    for (const value of ["role:coach", "role:", "player:1", "player", "igl", `user:${ID}`, ":"]) {
      expect(readWho(value)).toBeUndefined();
    }
  });

  it("offers the roster, then the players the element still names", () => {
    const roster = [
      { user_id: ID, name: "Brindle" },
      { user_id: "nope", name: "Odd" },
    ];
    const named = [
      { kind: "player", user_id: ID, name: "Brindle, before" },
      { kind: "player", user_id: OTHER, name: "Halden" },
      { kind: "role", role: "igl" },
      null,
    ] as const;
    expect(playerChoices(roster, named)).toEqual([
      { user_id: ID, name: "Brindle", former: false },
      { user_id: OTHER, name: "Halden", former: true },
    ]);
  });
});

describe("readStrat", () => {
  it("reads a strat as the API takes it, its steps in order and its clip kept", () => {
    const read = readStrat(
      fields({
        kind: "pistol",
        tags: "pistol,  Rush  B , PISTOL",
        notes: "  line one\r\nline two \n",
        video_url: " https://example.com/v ",
        rows: rows(
          { who: "role:entry", text: "  First   out " },
          {},
          { who: `player:${ID}`, text: "Plant", lineup: OTHER },
          { text: "Trade" },
        ),
      }),
      ID,
    );
    expect(read).toEqual({
      ok: true,
      plan: {
        map: "de_mirage",
        side: "T",
        kind: "pistol",
        title: "A execute",
        steps: [
          { who: { kind: "role", role: "entry" }, text: "First out" },
          { who: { kind: "player", user_id: ID }, text: "Plant" },
          { who: null, text: "Trade" },
        ],
        notes: "line one\nline two",
        tags: ["pistol", "Rush B"],
        clip_id: ID,
        video_url: "https://example.com/v",
      },
    });
  });

  it("says which rule of the contract a field breaks, and where", () => {
    const refused = (change: Partial<PlanFields>) => {
      const read = readStrat(fields(change), null);
      return read.ok ? null : [read.error, read.field];
    };
    expect(refused({ map: "de mirage" })).toEqual(["map_invalid", "place"]);
    expect(refused({ side: "X" })).toEqual(["map_invalid", "place"]);
    expect(refused({ title: " " })).toEqual(["title_invalid", "title"]);
    expect(refused({ title: "x".repeat(81) })).toEqual(["title_invalid", "title"]);
    expect(refused({ kind: "rush" })).toEqual(["text_invalid", null]);
    expect(refused({ rows: "{" })).toEqual(["text_invalid", "rows"]);
    expect(refused({ rows: '{"length":1}' })).toEqual(["text_invalid", "rows"]);
    expect(refused({ rows: rows({ who: "role:igl" }) })).toEqual(["text_invalid", "rows"]);
    expect(refused({ rows: rows({ text: "x".repeat(201) }) })).toEqual(["text_invalid", "rows"]);
    expect(refused({ rows: rows({ text: "a\u200bb" }) })).toEqual(["text_invalid", "rows"]);
    expect(refused({ rows: rows({ who: "role:coach", text: "a" }) })).toEqual([
      "who_invalid",
      "rows",
    ]);
    expect(refused({ rows: rows({ text: "a", lineup: "1" }) })).toEqual(["lineup_invalid", "rows"]);
    const many = (count: number) => rows(...Array.from({ length: count }, () => ({ text: "a" })));
    expect(refused({ rows: many(12) })).toBeNull();
    expect(refused({ rows: many(13) })).toEqual(["text_invalid", "rows"]);
    expect(refused({ notes: "x".repeat(2001) })).toEqual(["text_invalid", "notes"]);
    expect(refused({ notes: "a\u0007b" })).toEqual(["text_invalid", "notes"]);
    expect(refused({ tags: "a,b,c,d,e,f,g,h" })).toBeNull();
    expect(refused({ tags: "a,b,c,d,e,f,g,h,i" })).toEqual(["text_invalid", "tags"]);
    expect(refused({ tags: "x".repeat(25) })).toEqual(["text_invalid", "tags"]);
    expect(refused({ video_url: "http://example.com" })).toEqual(["url_invalid", "video_url"]);
  });

  it("reads rows that are not what the form sends as empty, never as a crash", () => {
    const read = readStrat(fields({ rows: '[null, 3, {"text": 4}, {"text": "kept"}]' }), null);
    expect(read.ok && read.plan.steps).toEqual([{ who: null, text: "kept" }]);
  });
});

describe("readExec", () => {
  it("reads an exec as the API takes it, tasks and steps in order", () => {
    const read = readExec(
      fields({
        site: "B",
        rows: rows({ who: "role:support", text: "Smoke", lineup: OTHER.toUpperCase() }, {}),
        steps: JSON.stringify(["  Smokes   land ", " ", "Go"]),
      }),
      null,
    );
    expect(read).toEqual({
      ok: true,
      plan: {
        map: "de_mirage",
        side: "T",
        site: "B",
        title: "A execute",
        timing: "1:15",
        tasks: [{ who: { kind: "role", role: "support" }, text: "Smoke", lineup_id: OTHER }],
        steps: ["Smokes land", "Go"],
        notes: "",
        clip_id: null,
        video_url: null,
      },
    });
  });

  it("refuses a site, a timing or steps the contract does not take", () => {
    const refused = (change: Partial<PlanFields>) => {
      const read = readExec(fields(change), null);
      return read.ok ? null : [read.error, read.field];
    };
    expect(refused({ site: "C" })).toEqual(["map_invalid", "place"]);
    expect(refused({ timing: "x".repeat(41) })).toEqual(["text_invalid", "timing"]);
    expect(refused({ steps: "nope" })).toEqual(["text_invalid", "steps"]);
    expect(refused({ steps: JSON.stringify(["x".repeat(201)]) })).toEqual([
      "text_invalid",
      "steps",
    ]);
    expect(refused({ steps: JSON.stringify(Array(13).fill("a")) })).toEqual([
      "text_invalid",
      "steps",
    ]);
    expect(refused({ steps: JSON.stringify(Array(12).fill("a")) })).toBeNull();
  });
});

describe("notes", () => {
  it("keeps line ends and tabs, trims, and bounds the length", () => {
    expect(cleanNotes(" \n a\r\n\tb\rc \n")).toBe("a\n\tb\nc");
    expect(cleanNotes("")).toBe("");
    expect(cleanNotes("x".repeat(2000))).toHaveLength(2000);
    expect(cleanNotes("x".repeat(2001))).toBeNull();
    expect(cleanNotes("a\u202eb")).toBeNull();
  });

  it("refuses a huge field on its length, before reading it", () => {
    const started = Date.now();
    expect(cleanNotes(`${" ".repeat(900_000)}x`)).toBeNull();
    const huge = (change: Partial<PlanFields>) => {
      const read = readStrat(fields(change), null);
      return read.ok ? null : [read.error, read.field];
    };
    expect(huge({ tags: Array.from({ length: 40_000 }, (_, i) => i).join(",") })).toEqual([
      "text_invalid",
      "tags",
    ]);
    expect(huge({ rows: `[${'"a",'.repeat(20_000)}"a"]` })).toEqual(["text_invalid", "rows"]);
    expect(huge({ title: "x".repeat(10_000) })).toEqual(["title_invalid", "title"]);
    expect(huge({ video_url: `https://a.example/${"x".repeat(5000)}` })).toEqual([
      "url_invalid",
      "video_url",
    ]);
    expect(huge({ side: "T".repeat(100) })).toEqual(["map_invalid", "place"]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("a write that only changes the clip", () => {
  const strat = {
    id: ID,
    map: "de_mirage",
    side: "T",
    kind: "eco",
    title: "Eco",
    steps: [
      { who: { kind: "player", user_id: OTHER, name: "Halden" }, text: "Plant" },
      { who: { kind: "role", role: "igl" }, text: "Call" },
      { who: null, text: "Trade" },
    ],
    notes: "n",
    tags: ["eco"],
    clip_id: null,
    video_url: null,
    clip: null,
    author_name: "Kestrel",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  } satisfies Strat;

  it("gives a strat back whole, the players by their id alone", () => {
    expect(stratWithClip(strat, ID)).toEqual({
      map: "de_mirage",
      side: "T",
      kind: "eco",
      title: "Eco",
      steps: [
        { who: { kind: "player", user_id: OTHER }, text: "Plant" },
        { who: { kind: "role", role: "igl" }, text: "Call" },
        { who: null, text: "Trade" },
      ],
      notes: "n",
      tags: ["eco"],
      clip_id: ID,
      video_url: null,
    });
  });

  it("gives an exec back whole, its tasks' lineups kept", () => {
    const exec = {
      id: ID,
      map: "de_mirage",
      side: "CT",
      site: "B",
      title: "Hold",
      timing: "",
      tasks: [{ who: null, text: "Molotov", lineup_id: OTHER }],
      steps: ["One"],
      notes: "",
      clip_id: ID,
      video_url: "https://example.com/v",
      clip: null,
      author_name: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    } satisfies Exec;
    const sent = execWithClip(exec, null);
    expect(sent.clip_id).toBeNull();
    expect(sent.tasks).toEqual([{ who: null, text: "Molotov", lineup_id: OTHER }]);
    expect(Object.keys(sent).sort()).toEqual(
      [
        "map",
        "side",
        "site",
        "title",
        "timing",
        "tasks",
        "steps",
        "notes",
        "clip_id",
        "video_url",
      ].sort(),
    );
  });
});

describe("refusals", () => {
  it("reads every code of the contract a strat or an exec can meet", () => {
    for (const code of [
      "team_not_found",
      "forbidden",
      "strat_not_found",
      "exec_not_found",
      "clip_not_found",
      "clip_in_use",
      "stratbook_full",
      "map_invalid",
      "title_invalid",
      "text_invalid",
      "url_invalid",
      "who_invalid",
      "lineup_invalid",
    ]) {
      expect(planError(code, 422)).toBe(code);
    }
    expect(planError("demo", 403)).toBe("read_only");
    expect(planError(null, 403)).toBe("forbidden");
    expect(planError("setpos_invalid", 422)).toBe("failed");
    expect(planError("lineup_not_found", 404)).toBe("failed");
    expect(planError(null, 502)).toBe("failed");
  });

  it("marks the part of the form a refusal of the API is about", () => {
    expect(planErrorField("title_invalid")).toBe("title");
    expect(planErrorField("map_invalid")).toBe("place");
    expect(planErrorField("url_invalid")).toBe("video_url");
    expect(planErrorField("who_invalid")).toBe("rows");
    expect(planErrorField("lineup_invalid")).toBe("rows");
    expect(planErrorField("text_invalid")).toBeNull();
    expect(planErrorField("stratbook_full")).toBeNull();
  });

  it("carries what happened in the address and reads it back", () => {
    expect(planNoticeParam({ type: "strat", done: "saved" })).toBe("done=strat.saved");
    expect(planNoticeParam({ type: "exec", error: "who_invalid" })).toBe("error=exec.who_invalid");
    expect(shownPlanNotice("strat.saved", undefined)).toEqual({ type: "strat", done: "saved" });
    expect(shownPlanNotice(undefined, "exec.forbidden")).toEqual({
      type: "exec",
      error: "forbidden",
    });
    expect(shownPlanNotice(undefined, "exec.<script>")).toEqual({ type: "exec", error: "failed" });
    // A lineup's notice is the page's own, and nothing else is one.
    expect(shownPlanNotice("saved", "setpos_invalid")).toBeNull();
    expect(shownPlanNotice("strat.nope", undefined)).toBeNull();
    expect(shownPlanNotice(["strat.saved"], undefined)).toBeNull();
    expect(planType("strat")).toBe("strat");
    expect(planType("lineup")).toBeNull();
  });

  it("has a message in both languages for every refusal, outcome, role and kind", () => {
    for (const messages of [english.stratbook, french.stratbook]) {
      expect(Object.keys(messages.planErrors).sort()).toEqual([...PLAN_ERRORS].sort());
      expect(Object.keys(messages.planDone).sort()).toEqual([...PLAN_DONE].sort());
      expect(Object.keys(messages.roles).sort()).toEqual([...GAME_ROLES].sort());
      expect(Object.keys(messages.kinds).sort()).toEqual([...STRAT_KINDS].sort());
      expect(Object.keys(messages.plans.exec)).toEqual(Object.keys(messages.plans.strat));
      expect(Object.keys(messages.rows.task)).toEqual(Object.keys(messages.rows.step));
    }
  });

  it("words a refusal and an outcome for its type", () => {
    const limits = { max: 150, rows: 12, text: 200, notes: 2000, timing: 40, tags: 8, tag: 24 };
    const fr = createTranslator({ locale: "fr", messages: french, namespace: "stratbook" });
    const en = createTranslator({ locale: "en", messages: english, namespace: "stratbook" });
    expect(fr("planErrors.stratbook_full", { ...limits, type: "strat" })).toContain(
      "150 strats au plus",
    );
    expect(fr("planErrors.stratbook_full", { ...limits, type: "exec" })).toContain(
      "150 execs au plus",
    );
    expect(en("planErrors.stratbook_full", { ...limits, type: "exec" })).toContain(
      "150 execs at most",
    );
    expect(fr("planDone.saved", { type: "strat" })).toBe("Strat enregistrée.");
    expect(fr("planDone.saved", { type: "exec" })).toBe("Exec enregistré.");
    expect(en("planDone.deleted", { type: "exec" })).toBe("Exec deleted.");
    expect(fr("plans.strat.rows", { count: 2 })).toBe("2 étapes");
    expect(en("plans.exec.rows", { count: 1 })).toBe("1 task");
    // The words about a row keep its place for the form to fill in.
    for (const messages of [english.stratbook.rows, french.stratbook.rows]) {
      for (const of of [messages.step, messages.task]) {
        for (const key of ["text", "who", "lineup", "up", "down", "remove", "moved", "removed"]) {
          expect(of[key as keyof typeof of]).toContain("{n}");
        }
      }
    }
  });
});

describe("the lists", () => {
  it("leaves out a plan with a value the site does not know", () => {
    const step = (role: string) => ({ who: { kind: "role", role }, text: "a" }) as const;
    const strat = { side: "T", kind: "eco", steps: [step("igl"), { who: null, text: "b" }] };
    const odd = [
      { ...strat, kind: "constructor" },
      { ...strat, side: "toString" },
      { ...strat, steps: [step("coach")] },
      { ...strat, steps: [{ who: { kind: "group", user_id: ID, name: "x" }, text: "a" }] },
      { ...strat, steps: [{ who: { kind: "player", user_id: "1", name: "x" }, text: "a" }] },
    ];
    expect(knownStrats([strat, ...odd] as unknown as Strat[])).toEqual([strat]);
    const exec = { side: "CT", site: "mid", tasks: [{ ...step("awp"), lineup_id: null }] };
    const off = [
      { ...exec, site: "C" },
      { ...exec, tasks: [{ ...step("__proto__"), lineup_id: null }] },
    ];
    expect(knownExecs([exec, ...off] as unknown as Exec[])).toEqual([exec]);
  });

  it("filters the strats and the execs, their order kept", () => {
    const strats = [
      { id: 1, side: "T", kind: "default" },
      { id: 2, side: "CT", kind: "retake" },
      { id: 3, side: "T", kind: "eco" },
    ] as const;
    const kept = (view: Parameters<typeof filterStrats>[1]) =>
      filterStrats(strats, view).map((s) => s.id);
    expect(kept({ stratSide: null, kind: null })).toEqual([1, 2, 3]);
    expect(kept({ stratSide: "T", kind: null })).toEqual([1, 3]);
    expect(kept({ stratSide: "T", kind: "eco" })).toEqual([3]);
    expect(kept({ stratSide: "CT", kind: "eco" })).toEqual([]);
    const execs = [
      { id: 1, side: "T", site: "A" },
      { id: 2, side: "T", site: "B" },
      { id: 3, side: "CT", site: "B" },
    ] as const;
    const held = (view: Parameters<typeof filterExecs>[1]) =>
      filterExecs(execs, view).map((e) => e.id);
    expect(held({ execSide: null, execSite: "B" })).toEqual([2, 3]);
    expect(held({ execSide: "T", execSite: "B" })).toEqual([2]);
    expect(held({ execSide: null, execSite: null })).toEqual([1, 2, 3]);
  });
});
