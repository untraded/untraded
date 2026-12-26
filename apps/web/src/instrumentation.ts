// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** Next.js runs this once as the server starts, before it answers anything. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { flushLightly } = await import("@/lib/light-flush");
    flushLightly();
  }
}
