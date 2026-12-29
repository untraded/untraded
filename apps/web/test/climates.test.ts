// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  besideTokens,
  CALM,
  calmDay,
  climatesCss,
  EVENING,
  MAIN,
  MARK,
  pageTokens,
  QUIET,
  QUIET_EVENING,
  QUIET_READ,
  TEXT,
  tokensOf,
} from "../src/lib/climate-tokens";
import { CLIMATES, climateOf, hasClimate, NEUTRAL } from "../src/lib/climates";
import { capped, chroma, contrast, legible, mix, oklab } from "../src/lib/color";
import { themeColor } from "../src/lib/theme-color";

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const THEMES = ["dark", "light"] as const;
const ALL = Object.entries({ neutral: NEUTRAL, ...CLIMATES }).flatMap(([name, climate]) =>
  THEMES.flatMap((theme) => [
    { name, theme, intensity: "calm", tokens: pageTokens(climate, theme) },
    { name, theme, intensity: "full", tokens: tokensOf(climate, theme) },
  ]),
);

/** The angle of a colour on the OKLab wheel, in degrees. */
function hue(hex: string): number {
  const [, a, b] = oklab(hex);
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
}

function distance(x: string, y: string): number {
  const [p, q] = [oklab(x), oklab(y)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

describe("the stylesheet of the climates", () => {
  it("is what the climates say (`vitest run test/climates.test.ts -u` writes it again)", async () => {
    await expect(climatesCss()).toMatchFileSnapshot(file("../src/app/climates.css"));
  });

  it("is where the site takes its colours: no other in the global stylesheet", () => {
    const css = readFileSync(file("../src/app/globals.css"), "utf8");
    expect(css).toContain('@import "./climates.css";');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    // Every token it hands to Tailwind exists: set by a climate, or another name for one.
    const known = new Set([...climatesCss().matchAll(/--([a-z-]+):/g)].map((m) => m[1]));
    for (const [, name] of css.matchAll(/^ {2}--([a-z-]+): var\(--[a-z-]+\);$/gm)) known.add(name);
    for (const [, name] of css.matchAll(/--color-[a-z-]+: var\(--([a-z-]+)\)/g)) {
      expect(known).toContain(name);
    }
  });
});

describe("the first screen of a page read for long", () => {
  it("has every token of its map's full climate, whatever is around it", () => {
    const css = climatesCss();
    for (const [map, climate] of Object.entries(CLIMATES)) {
      const [, body = ""] = css.split(`[data-tint="${map}"] {`);
      const set = body.slice(0, body.indexOf("}"));
      const [day, evening] = [tokensOf(climate, "light"), tokensOf(climate, "dark")];
      for (const name of Object.keys(day) as (keyof typeof day)[]) {
        expect(set, map).toContain(`  --${name}: light-dark(${day[name]}, ${evening[name]});`);
      }
    }
  });

  it("works out the other names of its tokens again, and leaves the theme alone", () => {
    const css = readFileSync(file("../src/app/globals.css"), "utf8");
    const [, body = ""] = css.split("\n:root,\n[data-tint] {\n");
    const set = body.slice(0, body.indexOf("}"));
    expect(set).toContain("--card: var(--background);");
    expect(set).not.toContain("color-scheme");
    // None is set anywhere else: it would then be the page's inside the first screen.
    const aliases = /^ {2}--([a-z-]+): var\(--[a-z-]+\);$/gm;
    const names = (text: string) => [...text.matchAll(aliases)].map((m) => m[1]);
    const theme = css.slice(css.indexOf("@theme inline"));
    expect(names(set).length).toBeGreaterThan(0);
    expect(names(css.replace(theme, "")).sort()).toEqual(names(set).sort());
  });

  it("is the only full part of the home page and of a report", () => {
    for (const path of ["../src/components/dashboard.tsx", "../src/app/sessions/[id]/page.tsx"]) {
      expect(readFileSync(file(path), "utf8"), path).not.toMatch(/<Climate [^>]*\bfull\b/);
    }
  });
});

describe("the page of a round, beside the model", () => {
  it("is as calm as a report by day, and in the map's full light in the evening", () => {
    const css = climatesCss();
    for (const [map, climate] of Object.entries(CLIMATES)) {
      const [day, evening] = [besideTokens(climate, "light"), besideTokens(climate, "dark")];
      expect(day, map).toEqual(pageTokens(climate, "light"));
      expect(evening, map).toEqual(tokensOf(climate, "dark"));
      // After the full light's rule, which it matches too.
      const [before, body = ""] = css.split(`[data-climate="${map}"][data-full="evening"]) {`);
      expect(before, map).toContain(`[data-tint="${map}"] {`);
      expect(body.slice(0, body.indexOf("}")), map).toContain(
        `--background: light-dark(${day.background}, ${evening.background});`,
      );
    }
  });
});

describe("a map's climate", () => {
  it("exists for every radar of ours", () => {
    const maps = readdirSync(file("../public/radars"))
      .flatMap((name) => /^(de_[a-z0-9]+)\.svg$/.exec(name)?.[1] ?? [])
      .sort();
    expect(maps.length).toBeGreaterThan(0);
    expect(Object.keys(CLIMATES).sort()).toEqual(maps);
  });

  it("is the neutral one for a map we do not know", () => {
    for (const map of [null, undefined, "", "de_unknown", "toString"]) {
      expect(hasClimate(map)).toBe(false);
      expect(climateOf(map)).toBe(NEUTRAL);
    }
    expect(climateOf("de_nuke")).toBe(CLIMATES.de_nuke);
  });

  it("has a calm variant: near paper by day, nearly black in the evening, the same hue", () => {
    for (const [map, climate] of Object.entries(CLIMATES)) {
      for (const theme of THEMES) {
        const [from, to] = [climate[theme].ground, pageTokens(climate, theme).background];
        expect(chroma(to), `${map}, ${theme}`).toBeLessThan(chroma(from));
        const turn = Math.abs(hue(from) - hue(to));
        // Of a dark colour, one step of a channel turns the hue by some degrees.
        expect(Math.min(turn, 360 - turn), `${map}, ${theme}`).toBeLessThan(20);
      }
      expect(oklab(calmDay(climate.light).ground)[0], map).toBeGreaterThan(0.94);
    }
  });

  it("has the same steps on every map in the evening, only its hue between them", () => {
    for (const [map, climate] of Object.entries({ neutral: NEUTRAL, ...CLIMATES })) {
      const t = pageTokens(climate, "dark");
      for (const name of Object.keys(EVENING) as (keyof typeof EVENING)[]) {
        const [lightness, most] = EVENING[name];
        expect(Math.abs(oklab(t[name])[0] - lightness), `${map}, ${name}`).toBeLessThan(0.015);
        expect(chroma(t[name]), `${map}, ${name}`).toBeLessThan(most + 0.003);
      }
      // The shell, the rules and the first screen each stand apart from the page.
      expect(contrast(t.chrome, t.background), map).toBeGreaterThan(1.12);
      expect(contrast(t.border, t.background), map).toBeGreaterThan(1.9);
      if (climate !== NEUTRAL) {
        expect(contrast(climate.dark.ground, t.background), map).toBeGreaterThan(1.15);
      }
    }
  });

  it("is as colourful on every map by day once calm: the ground, its tints and both texts", () => {
    // A colour is written in 256 steps a channel: a dark one lands a little beside its limit.
    const STEP = 0.003;
    for (const climate of [NEUTRAL, ...Object.values(CLIMATES)]) {
      const t = pageTokens(climate, "light");
      expect(chroma(t.background), t.background).toBeLessThanOrEqual(CALM.ground + STEP);
      expect(chroma(t["highlight-soft"]), t.background).toBeLessThanOrEqual(0.05);
      for (const name of ["foreground", "muted-foreground"] as const) {
        expect(chroma(t[name]), `${name} on ${t.background}`).toBeLessThanOrEqual(CALM.text + STEP);
      }
    }
    const grounds = Object.values(CLIMATES).map((c) => chroma(calmDay(c.light).ground));
    expect(Math.max(...grounds) / Math.min(...grounds)).toBeLessThan(1.6);
  });

  it("gives the browser's bar the neutral shell", () => {
    expect(themeColor("dark", true)).toBe(pageTokens(NEUTRAL, "dark").chrome);
    // Signed out, there is no shell: the page goes up to the bar.
    expect(themeColor("dark", false)).toBe(pageTokens(NEUTRAL, "dark").background);
    expect(themeColor("light", true)).toBe(NEUTRAL.light.ground);
  });
});

describe.each(ALL)("$name, $theme, $intensity", ({ theme, intensity, tokens: t }) => {
  const evening = theme === "dark" && intensity === "calm";
  const grounds = {
    background: t.background,
    chrome: t.chrome,
    muted: t.muted,
    chosen: t["highlight-soft"],
  };

  it("has text that reads on every ground", () => {
    for (const name of [
      "foreground",
      "muted-foreground",
      "highlight",
      "win",
      "loss",
      "ct",
      "t",
    ] as const) {
      for (const [ground, colour] of Object.entries(grounds)) {
        const ratio = contrast(t[name], colour);
        expect(ratio, `${name} on ${ground}`).toBeGreaterThanOrEqual(TEXT);
      }
    }
    expect(contrast(t["primary-foreground"], t.primary)).toBeGreaterThanOrEqual(TEXT);
    // A primary button turns to ink under the pointer, a destructive one fills.
    expect(contrast(t.background, t.foreground)).toBeGreaterThanOrEqual(TEXT);
    expect(contrast(t.background, t.loss)).toBeGreaterThanOrEqual(TEXT);
  });

  it("has a quieter text that still reads well, under the main one", () => {
    for (const [ground, colour] of Object.entries(grounds)) {
      const ratio = contrast(t["muted-foreground"], colour);
      expect(ratio, ground).toBeGreaterThanOrEqual(evening ? QUIET_EVENING : QUIET);
      expect(ratio / contrast(t.foreground, colour), ground).toBeLessThan(0.75);
    }
  });

  it("has a quieter text at 7:1 where it is read for long", () => {
    const read = intensity === "calm" ? [t.background, t.chrome, t.muted] : [t.background];
    for (const colour of read) {
      expect(contrast(t["muted-foreground"], colour), colour).toBeGreaterThanOrEqual(QUIET_READ);
    }
  });

  it.runIf(intensity === "calm")("is read for long: the main text far above the limit", () => {
    expect(contrast(t.foreground, t.background)).toBeGreaterThanOrEqual(MAIN);
  });

  it("has marks and edges that show on every ground", () => {
    for (const name of ["input", "primary"] as const) {
      for (const [ground, colour] of Object.entries(grounds)) {
        expect(contrast(t[name], colour), `${name} on ${ground}`).toBeGreaterThanOrEqual(MARK);
      }
    }
  });

  it("has a ruler band quieter than what is drawn on it", () => {
    // In the evening it shows by itself: the page is nearly black.
    const band = contrast(t.band, t.background);
    if (evening) expect(band).toBeGreaterThanOrEqual(MARK);
    else expect(band).toBeLessThan(2);
    expect(band).toBeLessThan(contrast(t.foreground, t.background) / 2);
    for (const name of ["foreground", "win", "loss"] as const) {
      expect(contrast(t[name], t.band), name).toBeGreaterThanOrEqual(MARK);
    }
  });

  it("keeps the CT blue and the T orange, apart from each other and from the ground", () => {
    expect(hue(t.ct)).toBeGreaterThan(240);
    expect(hue(t.ct)).toBeLessThan(275);
    expect(hue(t.t)).toBeGreaterThan(35);
    expect(hue(t.t)).toBeLessThan(70);
    expect(distance(t.ct, t.t)).toBeGreaterThan(0.2);
    expect(distance(t.win, t.loss)).toBeGreaterThan(0.2);
    for (const side of [t.ct, t.t]) {
      expect(distance(side, t.background)).toBeGreaterThan(0.25);
    }
  });
});

describe("the colour arithmetic", () => {
  it("measures contrast as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  it("mixes as the browser's color-mix(in oklab)", () => {
    expect(mix("#ff0000", 1, "#0000ff")).toBe("#ff0000");
    expect(mix("#ffffff", 0.5, "#000000")).toBe("#636363");
  });

  it("takes colour away only above the limit, at the same lightness", () => {
    expect(capped("#1f3530", 0.05)).toBe("#1f3530");
    const plum = capped("#43102f", 0.036);
    expect(chroma(plum)).toBeCloseTo(0.036, 2);
    expect(oklab(plum)[0]).toBeCloseTo(oklab("#43102f")[0], 2);
  });

  it("moves a colour only when it must, away from its ground", () => {
    expect(legible("#ffffff", ["#000000"], TEXT)).toBe("#ffffff");
    expect(contrast(legible("#1f5fd0", ["#1f2170"], TEXT), "#1f2170")).toBeGreaterThanOrEqual(TEXT);
    expect(contrast(legible("#ffd257", ["#ffffff"], TEXT), "#ffffff")).toBeGreaterThanOrEqual(TEXT);
  });
});
