// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { headers } from "next/headers";

/** Whether the page is asked for as a document: opened, reloaded, or a form sent without a script.
 * Not a move inside the site, a prefetch, a refresh or an action, which ask for the page's data
 * alone. Next.js hides its own headers here, and `Sec-Fetch-*` is absent on plain http. */
export async function isDocument(): Promise<boolean> {
  return (await headers()).get("accept")?.includes("text/html") ?? false;
}
