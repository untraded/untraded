// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// IBM Plex Sans and Mono, and Geologica for the headings (SIL Open Font License 1.1), served by the
// site itself: the files come from the @fontsource packages at build time, so no browser ever calls
// a font host. The paths must be written out in full: next/font only accepts literals.
//
// Every page preloads the sans weights, so the site uses 400 to 600 and no bold (700), and the
// headings' one file (25 KB, all its weights). The mono face appears on few pages (codes, formulas,
// admin): it loads when used, not preloaded.

import localFont from "next/font/local";

export const plexSans = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
  ],
  variable: "--font-plex-sans",
  display: "swap",
});

/** Headings, the main action and large figures. Until it arrives, Arial stands in, stretched by
 * next/font to its metrics: no line changes height. */
export const geologica = localFont({
  src: "../../node_modules/@fontsource-variable/geologica/files/geologica-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  variable: "--font-geologica",
  display: "swap",
  adjustFontFallback: "Arial",
});

export const plexMono = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
  ],
  variable: "--font-plex-mono",
  display: "swap",
  preload: false,
});
