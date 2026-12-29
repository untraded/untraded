// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { getMatch } from "@/lib/api";
import { firstPicture } from "@/lib/first-picture";
import { holdMatch } from "@/lib/known-match";

/** Around a match and its loading state, to ask for its map's picture early, and to give that state the
 * match (`knownMatch`). */
export default async function MatchLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  await firstPicture(async () => holdMatch(await getMatch((await params).id))?.map);
  return children;
}
