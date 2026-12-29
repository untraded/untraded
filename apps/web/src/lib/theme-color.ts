// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Viewport } from "next";
import type { Theme } from "@/i18n/locale";
import { pageTokens } from "./climate-tokens";
import { NEUTRAL } from "./climates";

/** The shell (rail, phone top bar) in each theme, on a page without a map: `--chrome`. */
export const CHROME_LIGHT = pageTokens(NEUTRAL, "light").chrome;
export const CHROME_DARK = pageTokens(NEUTRAL, "dark").chrome;

/**
 * The browser's bar colour (`<meta name="theme-color">`), matched to what is below it, the shell or
 * the page without one: the player's theme when they chose one in the settings, else one colour per
 * system theme.
 */
export function themeColor(theme: Theme, shell: boolean): Viewport["themeColor"] {
  const ground = shell ? "chrome" : "background";
  const [light, dark] = [pageTokens(NEUTRAL, "light")[ground], pageTokens(NEUTRAL, "dark")[ground]];
  if (theme === "light") return light;
  if (theme === "dark") return dark;
  return [
    { media: "(prefers-color-scheme: light)", color: light },
    { media: "(prefers-color-scheme: dark)", color: dark },
  ];
}
