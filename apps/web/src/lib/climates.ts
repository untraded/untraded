// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The climate of each map: the colour of its shadows, of its lamp and of the model's plaster, for
// the evening (dark theme) and the day (light theme). The model and the whole interface read the
// same few colours, so a page takes the light of its map; a page without one takes the neutral
// climate, the same table with its lamp off. The interface's tokens are worked out from these
// colours in `climate-tokens.ts`. Pure.

export interface Light {
  /** The table, and the page's background: one colour, so the model has no visible box. */
  ground: string;
  /** What the lamp does not reach. */
  shade: string;
  lamp: string;
  /** The plaster: lowest terrace, highest terrace, cut of the walls. */
  low: string;
  high: string;
  wall: string;
  /** Text on the ground, then the quieter text, and the colour of actions with its text. */
  ink: string;
  soft: string;
  act: string;
  onAct: string;
}

export interface Climate {
  dark: Light;
  light: Light;
}

export const CLIMATES: Record<string, Climate> = {
  // Reactor hall: bottle green, sodium lamp.
  de_cache: {
    dark: {
      ground: "#05332c",
      shade: "#0b8f9c",
      lamp: "#ffedbf",
      low: "#5fb49a",
      high: "#e6ecc4",
      wall: "#17705f",
      ink: "#effaf0",
      soft: "#a6d1c2",
      act: "#ffd257",
      onAct: "#0c2b25",
    },
    light: {
      ground: "#c4e4d3",
      shade: "#3f9aa0",
      lamp: "#fff4d8",
      low: "#cfe9da",
      high: "#fdfbea",
      wall: "#4fa78f",
      ink: "#05302a",
      soft: "#2a5a50",
      act: "#0b5a4c",
      onAct: "#f4fff6",
    },
  },
  // Noon on sandstone: burnt sienna, violet shadows.
  de_dust2: {
    dark: {
      ground: "#4a220a",
      shade: "#7d3a6a",
      lamp: "#ffe0a6",
      low: "#dd9a5c",
      high: "#f9e2b4",
      wall: "#9c4a1c",
      ink: "#fff3e2",
      soft: "#e6bd96",
      act: "#ffc861",
      onAct: "#3a1a06",
    },
    light: {
      ground: "#f8d8ac",
      shade: "#b0668f",
      lamp: "#fff3d2",
      low: "#f3cb98",
      high: "#fff6e0",
      wall: "#d07b3f",
      ink: "#42200a",
      soft: "#7a4520",
      act: "#8a3d0c",
      onAct: "#fff8ec",
    },
  },
  // Late afternoon in the palace: plum, apricot lamp.
  de_mirage: {
    dark: {
      ground: "#43102f",
      shade: "#7a2f9a",
      lamp: "#ffd3a4",
      low: "#cf7f96",
      high: "#f8dcc4",
      wall: "#8c2459",
      ink: "#fff0f4",
      soft: "#e3aec4",
      act: "#ffb58a",
      onAct: "#3b0c28",
    },
    light: {
      ground: "#f7cfdd",
      shade: "#a35bb8",
      lamp: "#ffeed6",
      low: "#f2bccb",
      high: "#fff3e9",
      wall: "#c9588a",
      ink: "#420f2e",
      soft: "#7d3558",
      act: "#9a1f5c",
      onAct: "#fff5f8",
    },
  },
  // Embers and brick: oxblood, candle light.
  de_inferno: {
    dark: {
      ground: "#4d1013",
      shade: "#8d2350",
      lamp: "#ffd59a",
      low: "#d97b62",
      high: "#f9dcb8",
      wall: "#a02a22",
      ink: "#fff1ec",
      soft: "#eab0a4",
      act: "#ffbf6b",
      onAct: "#430c0e",
    },
    light: {
      ground: "#fccdbf",
      shade: "#b8587c",
      lamp: "#fff0d0",
      low: "#f6b9a4",
      high: "#fff3e2",
      wall: "#d65a46",
      ink: "#4a0f12",
      soft: "#87392f",
      act: "#a3231c",
      onAct: "#fff6f2",
    },
  },
  // Silo under floodlights: cobalt, cold yellow.
  de_nuke: {
    dark: {
      ground: "#08306a",
      shade: "#1b62c4",
      lamp: "#fff3b0",
      low: "#6f9fd6",
      high: "#e8eecb",
      wall: "#1d57ad",
      ink: "#eef5ff",
      soft: "#a9c8f0",
      act: "#ffe45c",
      onAct: "#08254f",
    },
    light: {
      ground: "#c2dcfb",
      shade: "#5a8bdb",
      lamp: "#fffbdc",
      low: "#bed8f5",
      high: "#fdfdee",
      wall: "#5c93dd",
      ink: "#082a5c",
      soft: "#2f568d",
      act: "#10499c",
      onAct: "#f5f9ff",
    },
  },
  // Under the canopy: moss, green gold.
  de_ancient: {
    dark: {
      ground: "#27390a",
      shade: "#3c7a3c",
      lamp: "#fff0a0",
      low: "#8fb04e",
      high: "#eeeab8",
      wall: "#4d7317",
      ink: "#f7fbe6",
      soft: "#c2d596",
      act: "#e6e05a",
      onAct: "#1f2e06",
    },
    light: {
      ground: "#dbe9ae",
      shade: "#6f9f58",
      lamp: "#fffbd0",
      low: "#d0e29c",
      high: "#fcfbe2",
      wall: "#8bb347",
      ink: "#24350a",
      soft: "#50692a",
      act: "#47690f",
      onAct: "#fafdee",
    },
  },
  // Canal at dawn: turquoise water, sand.
  de_anubis: {
    dark: {
      ground: "#033e4c",
      shade: "#0a86a8",
      lamp: "#ffe3b8",
      low: "#4fb3bd",
      high: "#f6e6c2",
      wall: "#0d7588",
      ink: "#ebfbff",
      soft: "#9ad3de",
      act: "#ffcf8a",
      onAct: "#03303b",
    },
    light: {
      ground: "#b2e3ea",
      shade: "#4a9fbb",
      lamp: "#fff0d8",
      low: "#b5e2e4",
      high: "#fff8e8",
      wall: "#3fa9b8",
      ink: "#03343f",
      soft: "#24606c",
      act: "#086476",
      onAct: "#f0fdff",
    },
  },
  // Park at dusk: violet, amber street lamps.
  de_overpass: {
    dark: {
      ground: "#331653",
      shade: "#5a3bb5",
      lamp: "#ffdca8",
      low: "#a184cf",
      high: "#f1e2cf",
      wall: "#66349a",
      ink: "#f8f1ff",
      soft: "#cdb4ea",
      act: "#ffc46e",
      onAct: "#2a1145",
    },
    light: {
      ground: "#e2d0f7",
      shade: "#8a6bcd",
      lamp: "#fff1d8",
      low: "#d6c1ef",
      high: "#fdf6ec",
      wall: "#9c6fd2",
      ink: "#311550",
      soft: "#5f4186",
      act: "#65309c",
      onAct: "#fbf7ff",
    },
  },
  // Depot at night: mustard, rust, tungsten.
  de_train: {
    dark: {
      ground: "#423606",
      shade: "#8a5a12",
      lamp: "#ffe9a8",
      low: "#c9ac48",
      high: "#f6ecc0",
      wall: "#86690c",
      ink: "#fffae0",
      soft: "#dccb8a",
      act: "#ffd83d",
      onAct: "#352b03",
    },
    light: {
      ground: "#f2e08c",
      shade: "#b08a35",
      lamp: "#fff9d6",
      low: "#ead67c",
      high: "#fffbe4",
      wall: "#c4a028",
      ink: "#3b3004",
      soft: "#6b5a18",
      act: "#6b5400",
      onAct: "#fffced",
    },
  },
  // Above the clouds: indigo, pink first light.
  de_vertigo: {
    dark: {
      ground: "#1f2170",
      shade: "#3f4bd6",
      lamp: "#ffd6dc",
      low: "#8a90e0",
      high: "#f8dfe4",
      wall: "#3b3fae",
      ink: "#f2f2ff",
      soft: "#b9bcf2",
      act: "#ffb3c1",
      onAct: "#171955",
    },
    light: {
      ground: "#d0d4ff",
      shade: "#7480e6",
      lamp: "#fff0ee",
      low: "#c6cbfa",
      high: "#fff5f4",
      wall: "#7a80e6",
      ink: "#1b1d62",
      soft: "#474b96",
      act: "#3a3eb4",
      onAct: "#f7f8ff",
    },
  },
};

/** The lamp is off: settings, admin, lists of several maps, a map we do not know. */
export const NEUTRAL: Climate = {
  dark: {
    ground: "#1f3530",
    shade: "#44625e",
    lamp: "#e3e9e0",
    low: "#879d94",
    high: "#dde4da",
    wall: "#48675d",
    ink: "#eff6f1",
    soft: "#b0c6bd",
    act: "#d9b44a",
    onAct: "#16261f",
  },
  light: {
    ground: "#e8efea",
    shade: "#7f9a92",
    lamp: "#f6faf5",
    low: "#cfdbd4",
    high: "#f5f8f3",
    wall: "#7e9a8e",
    ink: "#14261f",
    soft: "#445950",
    act: "#24564a",
    onAct: "#f5faf6",
  },
};

/** Whether a map has its own light. */
export function hasClimate(map: string | null | undefined): map is string {
  return map != null && Object.hasOwn(CLIMATES, map);
}

/** A map's climate, the neutral one for a map without its own. */
export function climateOf(map: string | null | undefined): Climate {
  return (hasClimate(map) && CLIMATES[map]) || NEUTRAL;
}

const NAMES: Record<keyof Light, string> = {
  ground: "--ground",
  shade: "--shade",
  lamp: "--lamp",
  low: "--low",
  high: "--high",
  wall: "--wall",
  ink: "--ink",
  soft: "--soft",
  act: "--act",
  onAct: "--on-act",
};

/**
 * A map's own colours as CSS variables, for the style of one element (the model, a thumbnail): day
 * or evening, as the page's `color-scheme` says. A whole page takes its climate with `<Climate>`.
 */
export function climateVars(map: string | null | undefined): Record<string, string> {
  return varsOf(climateOf(map));
}

export function varsOf({ dark, light }: Climate): Record<string, string> {
  return Object.fromEntries(
    (Object.keys(NAMES) as (keyof Light)[]).map((key) => [
      NAMES[key],
      `light-dark(${light[key]}, ${dark[key]})`,
    ]),
  );
}

/** Linear light, 0 to 1, from `#rrggbb`. */
export function linear(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  const one = (shift: number) => (((n >> shift) & 255) / 255) ** 2.2;
  return [one(16), one(8), one(0)];
}
