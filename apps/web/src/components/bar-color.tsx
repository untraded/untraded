// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { cn } from "@/lib/cn";

/**
 * Keeps the browser's own bar (`<meta name="theme-color">`) of the ground under it, the shell's or,
 * on a page without it, the page's. Its colour follows the page's map (`climates.css`): the server
 * sends the neutral one. An element out of
 * sight takes the ground's colour through a transition of a millisecond, so the browser says itself
 * when it changes: another page, a map that streams in, the system's theme.
 */
export function BarColor({ shell }: { shell: boolean }) {
  const probe = useRef<HTMLSpanElement>(null);
  const path = usePathname();
  const apply = useCallback(() => {
    if (!probe.current) return;
    const colour = getComputedStyle(probe.current).backgroundColor;
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
      meta.content = colour;
    }
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page may bring its own metas
  useEffect(apply, [apply, path]);
  return (
    <span
      ref={probe}
      aria-hidden="true"
      onTransitionEnd={apply}
      className={cn(
        "pointer-events-none fixed top-0 size-0 transition-colors duration-1",
        shell ? "bg-chrome" : "bg-background",
      )}
    />
  );
}
