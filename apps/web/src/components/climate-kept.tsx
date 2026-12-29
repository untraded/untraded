// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";

/**
 * The light of the page just left, kept by a skeleton until the next page brings its own: from one
 * round to the next of a map, the ground never changes; to another map, it changes once. For a
 * `loading.tsx`, which does not know the map: `<ClimateKept />` in it is enough. Nothing on the
 * first page opened, nor after a page without a map.
 */
export function ClimateKept() {
  // The skeleton is rendered while the page it replaces is still in the document.
  const [light] = useState(() => {
    if (typeof document === "undefined") return null;
    const { climate, full } =
      document.querySelector<HTMLElement>("[data-climate]")?.dataset ?? ({} as DOMStringMap);
    return climate ? { climate, full } : null;
  });
  return light && <span hidden data-climate={light.climate} data-full={light.full} />;
}
