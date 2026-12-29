// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The little colour arithmetic the climates need: mixing as CSS `color-mix(in oklab, …)` does, and
// WCAG contrast. Colours are `#rrggbb`. Pure.

type Triple = [number, number, number];

function channels(hex: string): Triple {
  const n = Number.parseInt(hex.slice(1), 16);
  const one = (shift: number) => {
    const c = ((n >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [one(16), one(8), one(0)];
}

function hexOf(light: Triple): string {
  return `#${light
    .map((c) => {
      const s = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
      return Math.round(Math.min(1, Math.max(0, s)) * 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/** Lightness (0 to 1), then the two colour axes of OKLab. */
export function oklab(hex: string): Triple {
  const [r, g, b] = channels(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function light([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** The nearest colour a screen shows: same lightness and hue, less colour when it must be. */
function shown(lab: Triple): string {
  for (let keep = 1; keep > 0; keep -= 0.02) {
    const rgb = light([lab[0], lab[1] * keep, lab[2] * keep]);
    if (rgb.every((c) => c >= -0.0005 && c <= 1.0005)) return hexOf(rgb);
  }
  return hexOf(light([lab[0], 0, 0]));
}

/** `share` (0 to 1) of `a` in `b`, as `color-mix(in oklab, a share, b)`. */
export function mix(a: string, share: number, b: string): string {
  const [from, to] = [oklab(a), oklab(b)];
  return shown([
    from[0] * share + to[0] * (1 - share),
    from[1] * share + to[1] * (1 - share),
    from[2] * share + to[2] * (1 - share),
  ]);
}

/** How colourful a colour is, whatever its hue and lightness: its OKLCH chroma. */
export function chroma(hex: string): number {
  const [, a, b] = oklab(hex);
  return Math.hypot(a, b);
}

/** The same colour, no more colourful than `most`: lightness and hue stay. */
export function capped(hex: string, most: number): string {
  const share = most / chroma(hex);
  if (share >= 1) return hex;
  const [L, a, b] = oklab(hex);
  return shown([L, a * share, b * share]);
}

/** The colour at another lightness (0 to 1), of the same hue and no more colourful than `most`. */
export function toned(hex: string, lightness: number, most: number): string {
  const [, a, b] = oklab(hex);
  const share = Math.min(1, most / Math.max(chroma(hex), 1e-6));
  return shown([lightness, a * share, b * share]);
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * The colour itself when it reads on every ground, else the nearest one of the same hue that does:
 * lighter on dark grounds, darker on light ones.
 */
export function legible(colour: string, grounds: readonly string[], ratio: number): string {
  const reads = (hex: string) => grounds.every((ground) => contrast(hex, ground) >= ratio);
  if (reads(colour)) return colour;
  const [L, a, b] = oklab(colour);
  const step = grounds.every((ground) => luminance(ground) < 0.18) ? 0.005 : -0.005;
  for (let next = L + step; next > 0 && next < 1; next += step) {
    const hex = shown([next, a, b]);
    if (reads(hex)) return hex;
  }
  return step > 0 ? "#ffffff" : "#000000";
}
