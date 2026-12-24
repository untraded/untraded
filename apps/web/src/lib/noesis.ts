// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The page for players who leave Noesis (`/from-noesis`): whether this instance serves it, and
// whether Noesis's announced last day is over.

import { localDate } from "./format";

/** `UNTRADED_NOESIS_PAGE`: `on` serves the page; anything else (the default) answers 404 there. It
 * is about the project's own site, so a private instance has no use for it. */
export function noesisPageEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.UNTRADED_NOESIS_PAGE?.trim().toLowerCase() === "on";
}

/** The last day, as Noesis's site announces it (read on 2026-12-23). */
const LAST_DAY = "2026-12-31";

/** Whether that day is over where the visitor is: the page then no longer says "closes on". */
export function noesisClosed(now: Date, timeZone: string): boolean {
  return localDate(now.toISOString(), timeZone) > LAST_DAY;
}
