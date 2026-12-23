// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { FunnelStep } from "@/lib/api";

export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];

/** The period an address asks for (`?days=`), 30 days for anything else. */
export function readPeriod(value: string | string[] | undefined): Period {
  return PERIODS.find((days) => String(days) === value) ?? 30;
}

/** Under this many, one person more or less moves the share by 5 points or more: the page says the
 * number is small, and its share is not set in bold. */
export const FEW = 20;

/** A share of the step before: `value` from 0 to 100, and whether it stands on few. */
export interface Share {
  reached: number;
  of: number;
  value: number;
  few: boolean;
}

/** The share to show, or null: nothing before to compare with, or more than the step before (the
 * demo opened from a link elsewhere, a visit whose counting failed), where a share means nothing. */
export function share(reached: number | null, of: number | null): Share | null {
  if (reached === null || of === null || of <= 0 || reached > of) return null;
  return { reached, of, value: (reached / of) * 100, few: of < FEW };
}

/** The bars' lengths, from 0 to 100, out of the largest number of the group. */
export function bars(steps: readonly FunnelStep[]): number[] {
  const top = Math.max(0, ...steps.map((s) => s.count ?? 0));
  return steps.map((s) => (top === 0 ? 0 : ((s.count ?? 0) / top) * 100));
}

/** The steps before an account (visits) and from it on (accounts), in the API's order. */
export function groups(steps: readonly FunnelStep[]): {
  visits: FunnelStep[];
  accounts: FunnelStep[];
} {
  const cut = steps.findIndex((s) => s.key === "account");
  return cut < 0
    ? { visits: [...steps], accounts: [] }
    : { visits: steps.slice(0, cut), accounts: steps.slice(cut) };
}
