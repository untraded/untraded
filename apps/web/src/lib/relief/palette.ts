// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The colours the model is painted with: those of its map's climate (`lib/climates.ts`), all of
// them, whatever page it stands on. The page takes the same ones with `<Climate full>`. Pure.
import { tokensOf } from "@/lib/climate-tokens";
import { climateOf, climateVars, type Light } from "@/lib/climates";

export const COLOURS = ["ground", "shade", "lamp", "low", "high", "wall", "ink", "act"] as const;
export type Colour = (typeof COLOURS)[number] & keyof Light;

/** Red, green and blue as displayed, 0 to 1. */
export type Rgb = [number, number, number];
export type Palette = Record<Colour, Rgb>;

const known = new Map<string | null, Record<string, string>>();

/** The stage's own properties (`--rl-ground`..., and the two sides' colours), for the style of its
 * element: by day or in the evening as the page's `color-scheme` says. One source for all of them:
 * a property of the page read here for one colour and missing for another would paint the model
 * half in a climate and half in the other. */
export function stageVars(map: string | null | undefined): Record<string, string> {
  const key = map ?? null;
  const had = known.get(key);
  if (had) return had;
  const base = climateVars(map);
  const climate = climateOf(map);
  const [day, evening] = [tokensOf(climate, "light"), tokensOf(climate, "dark")];
  const vars: Record<string, string> = {};
  for (const one of COLOURS) vars[`--rl-${one}`] = base[`--${one}`] ?? "";
  for (const one of ["ct", "t"] as const) {
    vars[`--rl-${one}`] = `light-dark(${day[one]}, ${evening[one]})`;
  }
  known.set(key, vars);
  return vars;
}

/** A colour as a browser writes a computed one, or as `#rrggbb`; null for another notation. */
export function parseColour(css: string): Rgb | null {
  const text = css.trim().toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(text)?.[1];
  if (hex) {
    const n = Number.parseInt(hex, 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const [, kind, body = ""] = /^(rgba?|color)\((.*)\)$/.exec(text) ?? [];
  if (!kind || (kind === "color" && !body.startsWith("srgb "))) return null;
  const [r, g, b] = body.replace("srgb ", "").split(/[\s,/]+/);
  const share = (part: string | undefined) =>
    part?.endsWith("%")
      ? Number.parseFloat(part) / 100
      : Number(part ?? Number.NaN) / (kind === "color" ? 1 : 255);
  const rgb: Rgb = [share(r), share(g), share(b)];
  return rgb.every(Number.isFinite) ? rgb : null;
}

/** The palette as `read` finds it (a property's computed colour), the climate's else. */
export function paletteOf(
  map: string | null | undefined,
  tone: keyof ReturnType<typeof climateOf>,
  read: (name: string) => Rgb | null = () => null,
): Palette {
  const base = climateOf(map)[tone];
  const of = (key: Colour): Rgb => read(`--rl-${key}`) ?? parseColour(base[key]) ?? [0, 0, 0];
  return {
    ground: of("ground"),
    shade: of("shade"),
    lamp: of("lamp"),
    low: of("low"),
    high: of("high"),
    wall: of("wall"),
    ink: of("ink"),
    act: of("act"),
  };
}

/** Whether a palette is a day's: told from its ground, whatever set it. */
export function isDay({ ground: [r, g, b] }: Palette): boolean {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45;
}

/** Linear light from a displayed colour. */
export const linear = ([r, g, b]: Rgb): Rgb => [r ** 2.2, g ** 2.2, b ** 2.2];
