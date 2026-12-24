// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { withParams } from "@/lib/team-rounds";

/** The query of the address asked for, until its page is there. */
let asked: string | null = null;

/**
 * Changes parts of the page's address, one value or none by name, and the page with it. The filters
 * and the radar both write there: on a slow network one may ask while the page the other asked for
 * is still on its way, which gives up on it. So each starts from the address last asked for, not
 * from the one shown, and neither loses the other's choice. `meanwhile` runs within the transition.
 */
export function useAddress() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    if (!pending) asked = null;
  }, [pending]);
  useEffect(
    () => () => {
      asked = null;
    },
    [],
  );
  const ask = (params: Record<string, string | null>, meanwhile?: () => void) => {
    asked = withParams(asked ?? window.location.search, params);
    const href = `${window.location.pathname}${asked}`;
    startTransition(() => {
      meanwhile?.();
      router.replace(href, { scroll: false });
    });
  };
  return { pending, ask };
}
