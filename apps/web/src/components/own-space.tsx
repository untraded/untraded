// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

/** What shows when the address asks for the player's own space (`/?space=personal`, the switch's
 * link), for a `loading.tsx`, which is not given the address. */
export function OwnSpace({ children, otherwise }: { children: ReactNode; otherwise: ReactNode }) {
  return useSearchParams().get("space") === "personal" ? children : otherwise;
}
