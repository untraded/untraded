// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { robotsTxt } from "@/lib/search-engines";

// The instance's settings are read as it runs: never written when the image is built.
export const dynamic = "force-dynamic";

export function GET(): Response {
  return new Response(robotsTxt(), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
