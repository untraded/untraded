// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Every colour token of the site, worked out from a climate (`climates.ts`), and the stylesheet
// that carries them (`app/climates.css`). The colours that must read do: one that would not is
// moved, lighter or darker, until it does. Pure.
//
// `app/climates.css` is generated: change the climates or the rules here, then
// `pnpm vitest run test/climates.test.ts -u`. The same test fails when the two differ.
import { CLIMATES, type Climate, type Light, NEUTRAL } from "./climates";
import { capped, legible, mix, toned } from "./color";

/** Text, whatever its size (WCAG AA). */
export const TEXT = 4.5;
/** The quieter text, on the ground and on each of its tints: more than AA asks, as a report is read
 * for long. It stays under the main text, by far. */
export const QUIET = 5.75;
/** The same where it is read for long (WCAG AAA): on the ground of any page, and on a calm page under
 * the pointer and on the player's own row too. Not on what is chosen, where it would come too close
 * to the main text. */
export const QUIET_READ = 7;
/** The main text on the ground of a page read for long (calm, or without a map). */
export const MAIN = 11;
/** Marks and the edges of controls. */
export const MARK = 3;

/** The sides and the results keep their colour on every map; only their lightness follows it. */
const FIXED = {
  dark: { ct: "#6aa8ff", t: "#ff9a4d", win: "#6fd79a", loss: "#ff8f80" },
  light: { ct: "#1f5fd0", t: "#a84600", win: "#1f6f2a", loss: "#b3261e" },
} as const;

/** What the day's calm grounds are close to. */
const PAPER = "#fbfaf6";

/** By day, how much of the ground's tint the calm variant leaves on paper. */
const ON_PAPER = 0.34;

/** By day, the most colour (OKLCH chroma) the calm variant leaves to the ground, to the walls that
 * tint it, and to both texts. The same on every map: none tires more. */
export const CALM = { ground: 0.02, wall: 0.085, text: 0.055 } as const;

/** In the evening, the steps of a page read for long: a lightness, then the most colour (both
 * OKLCH). The same on every map, which leaves only a trace of its hue: the colour is the first
 * screen's and the model's. Nearly black, then the shell, the tints, the rules and the texts, each
 * apart from the one before. */
export const EVENING = {
  background: [0.185, 0.012],
  chrome: [0.25, 0.014],
  muted: [0.29, 0.016],
  "highlight-soft": [0.335, 0.02],
  "line-soft": [0.325, 0.014],
  border: [0.4, 0.016],
  input: [0.6, 0.02],
  band: [0.5, 0.024],
  foreground: [0.955, 0.014],
  "muted-foreground": [0.785, 0.022],
} as const;

/** In the evening, the quieter text of a page read for long, on each of its grounds. */
export const QUIET_EVENING = 6;

/**
 * The calm variant of a climate by day, for a page read for long: the map is still told by its hue,
 * on a ground close to paper, and by its action colour, which stays whole. `tokensOf` works out the
 * marks and the rules again from it.
 */
export function calmDay(day: Light): Light {
  return {
    ...day,
    ground: capped(mix(day.ground, ON_PAPER, PAPER), CALM.ground),
    wall: capped(day.wall, CALM.wall),
    ink: capped(day.ink, CALM.text),
    soft: capped(day.soft, CALM.text),
  };
}

/** How much of the ground is left, under the walls' colour, in each tint of it. */
const TINTS = {
  dark: { low: 0.76, chosen: 0.62 },
  light: { low: 0.86, chosen: 0.74 },
} as const;

/** How much of the walls' colour is in a ruler's band: context, so the quietest thing drawn. */
const BAND = { dark: 0.36, light: 0.26 } as const;

/** The tokens of a climate's full light. The others of `globals.css` are aliases of these. */
export const tokensOf = (climate: Climate, theme: "dark" | "light") =>
  tokensIn(climate[theme], theme, false);

function tokensIn(
  { ground, wall, ink, soft, act, onAct }: Light,
  theme: "dark" | "light",
  calm: boolean,
) {
  const tint = TINTS[theme];
  const low = mix(ground, tint.low, wall);
  const chosen = mix(ground, tint.chosen, wall);
  const grounds = [ground, low, chosen];
  const text = (colour: string, ratio = TEXT) => legible(colour, grounds, ratio);
  const mark = (colour: string) => legible(colour, grounds, MARK);
  return {
    background: ground,
    /** The shell: the page's own ground, but in the evening of a page read for long. */
    chrome: ground,
    foreground: text(ink),
    "muted-foreground": legible(text(soft, QUIET), calm ? [ground, low] : [ground], QUIET_READ),
    /** Under the pointer, the player's own row, the track of a bar. */
    muted: low,
    /** What is chosen. */
    "highlight-soft": chosen,
    /** Rules between things: seen, never needed. */
    border: mix(ink, 0.18, ground),
    "line-soft": mix(ink, 0.11, ground),
    /** The edge of a field, a button or a ruler's band. */
    input: mark(mix(ink, 0.42, ground)),
    /** The usual values of a ruler: a quiet fill, its edge (`input`) is what shows. */
    band: mix(wall, BAND[theme], ground),
    primary: act,
    "primary-foreground": legible(onAct, [act], TEXT),
    highlight: text(act),
    win: text(FIXED[theme].win),
    loss: text(FIXED[theme].loss),
    ct: text(FIXED[theme].ct),
    t: text(FIXED[theme].t),
  };
}

export type Tokens = ReturnType<typeof tokensOf>;

/** The tokens of a page read for long: a map's calm ones, or the neutral climate's. */
export function pageTokens(climate: Climate, theme: "dark" | "light"): Tokens {
  if (theme === "dark") return evening(climate.dark);
  return tokensIn(climate === NEUTRAL ? climate.light : calmDay(climate.light), "light", true);
}

/** In the evening, the steps of `EVENING` in the hue of the climate's ground; the action's colour
 * stays whole, the sides and the results keep theirs. */
function evening({ ground, act, onAct }: Light): Tokens {
  const step = (name: keyof typeof EVENING) => {
    const [lightness, most] = EVENING[name];
    return toned(ground, lightness, most);
  };
  const steps = Object.fromEntries(
    (Object.keys(EVENING) as (keyof typeof EVENING)[]).map((name) => [name, step(name)]),
  ) as Record<keyof typeof EVENING, string>;
  const grounds = [steps.background, steps.chrome, steps.muted, steps["highlight-soft"]];
  const text = (colour: string) => legible(colour, grounds, TEXT);
  /** What is also drawn over a ruler's band. */
  const drawn = (colour: string) => legible(text(colour), [steps.band], MARK);
  return {
    ...steps,
    "muted-foreground": legible(
      legible(steps["muted-foreground"], grounds, QUIET_EVENING),
      [steps.background, steps.chrome, steps.muted],
      QUIET_READ,
    ),
    input: legible(steps.input, grounds, MARK),
    band: legible(steps.band, [steps.background], MARK),
    primary: act,
    "primary-foreground": legible(onAct, [act], TEXT),
    highlight: text(act),
    win: drawn(FIXED.dark.win),
    loss: drawn(FIXED.dark.loss),
    ct: text(FIXED.dark.ct),
    t: text(FIXED.dark.t),
  };
}

/** The tokens of a page that reads beside the model (a round): by day a calm ground, the full light
 * being the model's alone; in the evening the full one, dark enough to read on. */
export const besideTokens = (climate: Climate, theme: "dark" | "light"): Tokens =>
  (theme === "light" ? pageTokens : tokensOf)(climate, theme);

/** Each token's pair of colours, as CSS. */
function pairs(climate: Climate, of: typeof tokensOf): Map<string, string> {
  const [light, dark] = [of(climate, "light"), of(climate, "dark")];
  return new Map(
    (Object.keys(light) as (keyof Tokens)[]).map((name) => [
      name,
      `light-dark(${light[name]}, ${dark[name]})`,
    ]),
  );
}

/** A rule with the tokens that `under`, the rules it comes over, do not already set so. */
function rule(selector: string, tokens: Map<string, string>, under?: Map<string, string>): string {
  const lines = [...tokens]
    .filter(([name, value]) => under?.get(name) !== value)
    .map(([name, value]) => `  --${name}: ${value};`);
  return `${selector} {\n${lines.join("\n")}\n}\n`;
}

/** `app/climates.css`: the neutral climate, then each map's: calm for a page that names it, full for
 * one that asks for it or for the part of a page that does (`FirstScreen`), whose tokens are all
 * set again: what is around them may be of any climate. Then the page beside the model, which is
 * full in the evening only. */
export function climatesCss(): string {
  const neutral = pairs(NEUTRAL, pageTokens);
  return [
    `/* SPDX-FileCopyrightText: 2026 The Untraded Authors */
/* SPDX-License-Identifier: AGPL-3.0-only */

/* Generated from lib/climates.ts and lib/climate-tokens.ts: do not edit. To write it again:
 * pnpm vitest run test/climates.test.ts -u */
`,
    rule(":root", neutral),
    ...Object.entries(CLIMATES).flatMap(([map, climate]) => {
      const full = pairs(climate, tokensOf);
      return [
        rule(`:root:has([data-climate="${map}"])`, pairs(climate, pageTokens), neutral),
        rule(`:root:has([data-climate="${map}"][data-full]),\n[data-tint="${map}"]`, full),
        rule(
          `:root:has([data-climate="${map}"][data-full="evening"])`,
          pairs(climate, besideTokens),
          full,
        ),
      ];
    }),
  ].join("\n");
}
