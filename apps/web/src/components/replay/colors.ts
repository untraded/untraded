// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The theme's colours for what is drawn on a canvas, which reads no CSS.

/** The theme's colours, as the page resolves them (see `readColors`). */
export interface SceneColors {
  radar: string;
  foreground: string;
  muted: string;
  card: string;
  ct: string;
  t: string;
  highlight: string;
  loss: string;
}

/** The theme's colours, resolved by the browser (the tokens are `light-dark()` pairs). */
export function readColors(probe: HTMLElement): SceneColors {
  const read = (token: string) => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  };
  return {
    radar: read("--foreground"),
    foreground: read("--foreground"),
    muted: read("--muted-foreground"),
    card: read("--card"),
    ct: read("--ct"),
    t: read("--t"),
    highlight: read("--highlight"),
    loss: read("--loss"),
  };
}

/** Calls `changed` when the theme does: the user's choice (`data-theme` on `<html>`) or the
 * system's. Returns what stops it. */
export function watchTheme(changed: () => void): () => void {
  const themes = new MutationObserver(changed);
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", changed);
  return () => {
    themes.disconnect();
    dark.removeEventListener("change", changed);
  };
}
