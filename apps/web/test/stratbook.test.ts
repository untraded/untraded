// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import {
  CLIP_REJECTIONS,
  CLIP_SEND_ERRORS,
  chosenMap,
  cleanLine,
  cleanSetpos,
  cleanVideoUrl,
  clipKind,
  clipRefusal,
  clipRejection,
  clipSendError,
  clipSrc,
  errorField,
  filterLineups,
  idParam,
  knownLineups,
  LINEUP_DONE,
  LINEUP_ERRORS,
  type LineupFields,
  lineupError,
  mapParam,
  offeredMaps,
  oneForm,
  readLineup,
  shownDone,
  shownError,
  stratbookHref,
  videoHost,
  viewOf,
  withClip,
} from "../src/lib/stratbook";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("cleanSetpos", () => {
  it("rebuilds the command from its numbers, in one spelling", () => {
    expect(cleanSetpos("setpos 1296.000000 -1136.5 -167.96875;setang -5.28 -150.48 0.000000")).toBe(
      "setpos 1296.000000 -1136.5 -167.96875; setang -5.28 -150.48 0.000000",
    );
    expect(cleanSetpos("  SETPOS 1 2 3 ;  SetAng 4 5 ; ")).toBe("setpos 1 2 3; setang 4 5");
    expect(cleanSetpos("setpos\t1 2 3;\nsetang 4 5 6")).toBe("setpos 1 2 3; setang 4 5 6");
  });

  it("refuses anything that is not that one command", () => {
    for (const text of [
      "",
      "setpos 1 2 3",
      "setang 1 2",
      "setpos 1 2; setang 4 5",
      "setpos 1 2 3; setang 4",
      "setpos 1 2 3; setang 4 5 6 7",
      "setpos 1 2 3; setang 4 5; quit",
      "setpos 1 2 3; setang 4 5; bind k kill",
      "quit; setpos 1 2 3; setang 4 5",
      "setpos a b c; setang d e",
      "setpos 1e3 2 3; setang 4 5",
      "setpos 1. 2 3; setang 4 5",
      "setpos +1 2 3; setang 4 5",
      'setpos 1 2 3; setang 4 5 "',
      "setpos 1 2 3; setang 4 5\nquit",
      "setpos １ 2 3; setang 4 5",
    ]) {
      expect(cleanSetpos(text), text).toBeNull();
    }
  });

  it("refuses a command over 120 characters", () => {
    const long = `setpos ${"1".repeat(60)} 2 3; setang ${"4".repeat(50)} 5`;
    expect(long.length).toBeGreaterThan(120);
    expect(cleanSetpos(long)).toBeNull();
  });
});

describe("cleanVideoUrl", () => {
  it("keeps an https address", () => {
    expect(cleanVideoUrl(" https://youtu.be/abc?t=12 ")).toBe("https://youtu.be/abc?t=12");
    expect(cleanVideoUrl(`https://example.com/${"a".repeat(280)}`)).not.toBeNull();
  });

  it("refuses every other scheme, and what is not an address", () => {
    for (const text of [
      "",
      "http://example.com/a",
      "HTTPS://example.com/a",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "//example.com/a",
      "/teams/x",
      "example.com/a",
      "https://",
      "https:///a",
      "https://\\evil.example",
      "https://example.com\\@evil.example",
      "https://@evil.example",
      "https://exa mple.com",
      "https://example.com/a\nb",
      "https://example.com/‮gpj.exe",
      "ftp://example.com",
      " javascript:https://example.com",
    ]) {
      expect(cleanVideoUrl(text), text).toBeNull();
    }
  });

  it("refuses an address over 300 characters", () => {
    expect(cleanVideoUrl(`https://example.com/${"a".repeat(300)}`)).toBeNull();
  });

  it("names the host a link really leads to", () => {
    expect(videoHost("https://www.youtube.com/watch?v=1")).toBe("youtube.com");
    expect(videoHost("https://youtube.com@evil.example/watch")).toBe("evil.example");
    expect(videoHost("http://example.com")).toBeNull();
  });
});

describe("cleanLine", () => {
  it("folds blank space and bounds the length", () => {
    expect(cleanLine("  Stairs   from\tT spawn ", 1, 80)).toBe("Stairs from T spawn");
    expect(cleanLine("   ", 0, 200)).toBe("");
    expect(cleanLine("   ", 1, 80)).toBeNull();
    expect(cleanLine("a".repeat(81), 1, 80)).toBeNull();
    expect(cleanLine("é".repeat(80), 1, 80)).toBe("é".repeat(80));
  });

  it("refuses control and invisible characters", () => {
    expect(cleanLine("a\u0000b", 1, 80)).toBeNull();
    expect(cleanLine("a‮b", 1, 80)).toBeNull();
    expect(cleanLine("a​b", 1, 80)).toBeNull();
  });
});

const FIELDS: LineupFields = {
  map: "de_mirage",
  side: "T",
  site: "A",
  grenade: "smoke",
  throw: "jump",
  title: " Stairs  from T spawn ",
  from_text: "Left corner",
  aim_text: "",
  setpos: "setpos 1 2 3;setang 4 5",
  video_url: "https://example.com/v",
};

describe("readLineup", () => {
  it("reads a lineup as the API takes it, the clip kept", () => {
    expect(readLineup(FIELDS, ID)).toEqual({
      ok: true,
      lineup: {
        map: "de_mirage",
        side: "T",
        site: "A",
        grenade: "smoke",
        throw: "jump",
        title: "Stairs from T spawn",
        from_text: "Left corner",
        aim_text: "",
        setpos: "setpos 1 2 3; setang 4 5",
        clip_id: ID,
        video_url: "https://example.com/v",
      },
    });
  });

  it("sends no command and no link when the fields are empty", () => {
    const read = readLineup({ ...FIELDS, setpos: "  ", video_url: "" }, null);
    expect(read.ok && read.lineup.setpos).toBeNull();
    expect(read.ok && read.lineup.video_url).toBeNull();
    expect(read.ok && read.lineup.clip_id).toBeNull();
  });

  it("says which rule of the contract a field breaks", () => {
    const error = (change: Partial<LineupFields>) => {
      const read = readLineup({ ...FIELDS, ...change }, null);
      return read.ok ? null : read.error;
    };
    expect(error({ map: "de_mirage/../x" })).toBe("map_invalid");
    expect(error({ side: "t" })).toBe("map_invalid");
    expect(error({ site: "C" })).toBe("map_invalid");
    expect(error({ grenade: "decoy" })).toBe("text_invalid");
    expect(error({ throw: "crouch" })).toBe("text_invalid");
    expect(error({ title: "" })).toBe("title_invalid");
    expect(error({ title: "a".repeat(81) })).toBe("title_invalid");
    expect(error({ from_text: "a".repeat(201) })).toBe("text_invalid");
    expect(error({ aim_text: "a\u0007" })).toBe("text_invalid");
    expect(error({ setpos: "setpos 1 2 3; setang 4 5; quit" })).toBe("setpos_invalid");
    expect(error({ video_url: "http://example.com" })).toBe("url_invalid");
  });

  it("gives a lineup back unchanged but for its clip", () => {
    const read = readLineup(FIELDS, null);
    if (!read.ok) throw new Error("unreadable");
    const lineup = {
      ...read.lineup,
      id: ID,
      clip: null,
      author_name: "Kestrel",
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
    };
    expect(withClip(lineup, ID)).toEqual({ ...read.lineup, clip_id: ID });
    expect(Object.keys(withClip(lineup, null))).not.toContain("author_name");
  });
});

describe("refusals", () => {
  it("reads every code of the contract a lineup can meet", () => {
    for (const code of [
      "team_not_found",
      "forbidden",
      "lineup_not_found",
      "clip_not_found",
      "clip_in_use",
      "stratbook_full",
      "map_invalid",
      "title_invalid",
      "text_invalid",
      "setpos_invalid",
      "url_invalid",
    ]) {
      expect(lineupError(code, 422)).toBe(code);
    }
    expect(lineupError("demo", 403)).toBe("read_only");
    expect(lineupError(null, 403)).toBe("forbidden");
    expect(lineupError("who_invalid", 422)).toBe("failed");
    expect(lineupError(null, 503)).toBe("failed");
  });

  it("has a message in both languages for every refusal and outcome", () => {
    for (const messages of [english.stratbook, french.stratbook]) {
      expect(Object.keys(messages.errors).sort()).toEqual([...LINEUP_ERRORS].sort());
      expect(Object.keys(messages.done).sort()).toEqual([...LINEUP_DONE].sort());
      expect(Object.keys(messages.clip.errors).sort()).toEqual([...CLIP_SEND_ERRORS].sort());
      expect(Object.keys(messages.clip.rejected).sort()).toEqual([...CLIP_REJECTIONS].sort());
    }
  });

  it("reads what the address says happened", () => {
    expect(shownError(undefined)).toBeNull();
    expect(shownError("setpos_invalid")).toBe("setpos_invalid");
    expect(shownError("<script>")).toBe("failed");
    expect(shownError(["a", "b"])).toBeNull();
    expect(shownDone("created")).toBe("created");
    expect(shownDone("nope")).toBeNull();
  });

  it("marks the field a refusal is about", () => {
    expect(errorField("title_invalid")).toBe("title");
    expect(errorField("text_invalid")).toBe("texts");
    expect(errorField("setpos_invalid")).toBe("setpos");
    expect(errorField("url_invalid")).toBe("video_url");
    expect(errorField("map_invalid")).toBe("place");
    expect(errorField("forbidden")).toBeNull();
  });
});

describe("the page's address", () => {
  const maps = [
    { map: "de_inferno", lineups: 2, strats: 0, execs: 0 },
    { map: "de_mirage", lineups: 6, strats: 0, execs: 0 },
  ];

  it("offers a reader the maps with something in them, an editor all of them", () => {
    expect(offeredMaps(maps, false, null).map((m) => m.map)).toEqual(["de_mirage", "de_inferno"]);
    expect(offeredMaps(maps, false, "de_nuke").map((m) => m.map)).toEqual([
      "de_mirage",
      "de_inferno",
      "de_nuke",
    ]);
    const all = offeredMaps(maps, true, null);
    expect(all).toHaveLength(10);
    expect(all.find((m) => m.map === "de_nuke")).toEqual({
      map: "de_nuke",
      lineups: 0,
      strats: 0,
      execs: 0,
    });
    expect(offeredMaps([], false, null)).toEqual([]);
  });

  it("lists a map the API serves and the site does not know, never an odd id", () => {
    const more = [...maps, { map: "de_basalt", lineups: 1, strats: 0, execs: 0 }];
    expect(offeredMaps(more, false, null).map((m) => m.map)).toContain("de_basalt");
    const odd = [...maps, { map: "../admin", lineups: 1, strats: 0, execs: 0 }];
    expect(offeredMaps(odd, false, null).map((m) => m.map)).not.toContain("../admin");
  });

  it("opens on the map asked for, else on the fullest", () => {
    const offered = offeredMaps(maps, false, null);
    expect(chosenMap(offered, "de_inferno")).toBe("de_inferno");
    expect(chosenMap(offered, "de_cache")).toBe("de_mirage");
    expect(chosenMap(offered, null)).toBe("de_mirage");
    expect(chosenMap([], "de_mirage")).toBeNull();
  });

  it("reads the view from the address, unknown values left out", () => {
    expect(
      viewOf({ side: "CT", site: "mid", grenade: "he", lineup: ID.toUpperCase(), edit: "1" }, "m"),
    ).toMatchObject({ map: "m", side: "CT", site: "mid", grenade: "he", lineup: ID, form: "edit" });
    expect(
      viewOf({ side: "X", site: ["B", "A"], lineup: "1", edit: "1", new: "strat" }, "m"),
    ).toMatchObject({ map: "m", side: null, site: "B", grenade: null, lineup: null, form: null });
    expect(viewOf({ new: "lineup" }, "m").form).toBe("new");
  });

  it("reads the strats' and the execs' part of the view, one form at a time", () => {
    const view = viewOf(
      { strat_side: "T", kind: "pistol", strat: ID, exec_side: "CT", exec_site: "B", exec: ID },
      "m",
    );
    expect(view).toMatchObject({
      stratSide: "T",
      kind: "pistol",
      strat: ID,
      stratForm: null,
      execSide: "CT",
      execSite: "B",
      exec: ID,
      execForm: null,
    });
    expect(viewOf({ kind: "rush", strat: "1", exec_site: "C" }, "m")).toMatchObject({
      kind: null,
      strat: null,
      execSite: null,
    });
    expect(viewOf({ strat: ID, edit: "strat" }, "m").stratForm).toBe("edit");
    expect(viewOf({ exec: ID, edit: "exec" }, "m").execForm).toBe("edit");
    expect(viewOf({ edit: "strat" }, "m").stratForm).toBeNull();
    // A lineup's `edit=1` edits no strat, and a new element's form closes every other.
    expect(viewOf({ lineup: ID, strat: ID, edit: "1" }, "m")).toMatchObject({
      form: "edit",
      stratForm: null,
    });
    expect(viewOf({ new: "exec", strat: ID, edit: "strat", lineup: ID }, "m")).toMatchObject({
      form: null,
      stratForm: null,
      execForm: "new",
    });
  });

  it("writes the strats' and the execs' part back, and reads it the same", () => {
    const base = viewOf({}, "de_mirage");
    expect(stratbookHref("northwind", { ...base, stratSide: "CT", kind: "eco", strat: ID })).toBe(
      `/teams/northwind/stratbook?map=de_mirage&strat_side=CT&kind=eco&strat=${ID}`,
    );
    expect(stratbookHref("northwind", { ...base, strat: ID, stratForm: "new" })).toBe(
      "/teams/northwind/stratbook?map=de_mirage&new=strat",
    );
    expect(stratbookHref("northwind", { ...base, exec: ID, execForm: "edit" })).toBe(
      `/teams/northwind/stratbook?map=de_mirage&exec=${ID}&edit=exec`,
    );
    const views = [
      { ...base, lineup: ID, strat: ID, exec: ID, execSite: "mid" as const },
      { ...base, lineup: ID, strat: ID, stratForm: "edit" as const },
      { ...base, lineup: ID, form: "edit" as const, strat: ID },
      { ...base, lineup: ID, execForm: "new" as const },
    ];
    for (const view of views) {
      const query = Object.fromEntries(
        new URL(stratbookHref("northwind", view), "http://x").searchParams,
      );
      expect(viewOf(query, "de_mirage")).toEqual(view);
    }
    // Two forms asked for at once: the address keeps one.
    const both = stratbookHref("northwind", {
      ...base,
      lineup: ID,
      form: "edit",
      strat: ID,
      stratForm: "edit",
    });
    expect(both).toContain("edit=1");
    expect(both).not.toContain("edit=strat");
    // A lineup's form opened while a new strat's is: the block that opens its own closes the
    // others (`oneForm`), so that the address asks for the one just clicked.
    const asked = stratbookHref("northwind", {
      ...oneForm({ ...base, stratForm: "new" }),
      lineup: ID,
      form: "edit",
    });
    expect(viewOf(Object.fromEntries(new URL(asked, "http://x").searchParams), "m")).toMatchObject({
      lineup: ID,
      form: "edit",
      stratForm: null,
    });
  });

  it("writes the view back, the map always", () => {
    expect(stratbookHref("northwind")).toBe("/teams/northwind/stratbook");
    expect(stratbookHref("northwind", { map: "de_mirage" })).toBe(
      "/teams/northwind/stratbook?map=de_mirage",
    );
    expect(
      stratbookHref("northwind", { map: "de_mirage", side: "T", grenade: "smoke", lineup: ID }),
    ).toBe(`/teams/northwind/stratbook?map=de_mirage&side=T&grenade=smoke&lineup=${ID}`);
    expect(stratbookHref("northwind", { map: "de_mirage", lineup: ID, form: "edit" })).toContain(
      "&edit=1",
    );
    expect(stratbookHref("northwind", { map: "de_mirage", lineup: ID, form: "new" })).toBe(
      "/teams/northwind/stratbook?map=de_mirage&new=lineup",
    );
  });

  it("takes ids and maps from an address only when they are ones", () => {
    expect(idParam(ID)).toBe(ID);
    expect(idParam("../x")).toBeNull();
    expect(idParam(undefined)).toBeNull();
    expect(mapParam("de_mirage")).toBe("de_mirage");
    expect(mapParam("de_mirage&x=1")).toBeNull();
    expect(mapParam(["de_mirage"])).toBeNull();
  });

  it("leaves out a lineup with a value the site does not know", () => {
    const ok = { side: "T", site: "A", grenade: "smoke", throw: "jump" } as const;
    const odd = [
      { ...ok, grenade: "constructor" },
      { ...ok, side: "toString" },
      { ...ok, site: "C" },
      { ...ok, throw: "crouch" },
    ] as unknown as (typeof ok)[];
    expect(knownLineups([ok, ...odd])).toEqual([ok]);
  });

  it("filters the lineups, their order kept", () => {
    const lineups = [
      { id: 1, side: "T", site: "A", grenade: "smoke" },
      { id: 2, side: "CT", site: "A", grenade: "flash" },
      { id: 3, side: "T", site: "B", grenade: "smoke" },
    ] as const;
    const ids = (view: Parameters<typeof filterLineups>[1]) =>
      filterLineups(lineups, view).map((l) => l.id);
    expect(ids({ side: null, site: null, grenade: null })).toEqual([1, 2, 3]);
    expect(ids({ side: "T", site: null, grenade: null })).toEqual([1, 3]);
    expect(ids({ side: "T", site: "B", grenade: "smoke" })).toEqual([3]);
    expect(ids({ side: "CT", site: "B", grenade: null })).toEqual([]);
  });
});

describe("clips", () => {
  it("reads a clip's format from its first bytes", () => {
    const mp4 = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
    expect(clipKind(mp4)).toBe("mp4");
    expect(clipKind(webm)).toBe("webm");
    expect(clipKind(new TextEncoder().encode("<html><body>"))).toBeNull();
    expect(clipKind(new Uint8Array())).toBeNull();
  });

  it("says why a clip was not sent", () => {
    expect(clipSendError(413, '{"detail":{"reason":"too_large"}}')).toBe("too_large");
    expect(clipSendError(429, '{"detail":{"reason":"quota_day"}}')).toBe("quota_day");
    expect(clipSendError(403, '{"detail":"demo"}')).toBe("demo");
    expect(clipSendError(403, '{"detail":{"reason":"team_consent_required"}}')).toBe(
      "team_consent_required",
    );
    expect(clipSendError(503, '{"detail":{"reason":"off"}}')).toBe("off");
    expect(clipSendError(503, "")).toBe("off");
    expect(clipSendError(413, "<html>")).toBe("too_large");
    expect(clipSendError(411, '{"detail":{"reason":"length_required"}}')).toBe("unknown");
    expect(clipSendError(422, '{"detail":{"reason":"network"}}')).toBe("unknown");
    expect(clipSendError(0, "")).toBe("network");
    expect(clipSendError(502, "")).toBe("network");
    expect(clipSendError(500, "null")).toBe("unknown");
  });

  it("closes the sending when the API says so, or cannot say", () => {
    expect(clipRefusal(null)).toBe("off");
    expect(clipRefusal({ refusal: null })).toBeNull();
    expect(clipRefusal({ refusal: "quota_bytes" })).toBe("quota_bytes");
    expect(clipRefusal({ refusal: "something_new" })).toBe("unknown");
  });

  it("words a rejection, an unknown one as a failure", () => {
    expect(clipRejection("too_long")).toBe("too_long");
    expect(clipRejection("new_reason")).toBe("failed");
    expect(clipRejection(null)).toBe("failed");
  });

  it("builds a clip's address on the site, never from an odd id", () => {
    expect(clipSrc("northwind", ID)).toBe(`/api/teams/northwind/clips/${ID}`);
    expect(clipSrc("northwind", ID, "thumbnail")).toBe(
      `/api/teams/northwind/clips/${ID}/thumbnail`,
    );
    expect(clipSrc("northwind", "../../me")).toBeNull();
  });
});
