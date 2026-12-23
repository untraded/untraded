// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What `/` and `/welcome` ask the API to place a new player (`lib/onboarding.ts` decides).

import { findExtension, findMatches, findUploads } from "./api";
import { hasArrivals } from "./onboarding";

/** Whether anything of the signed-in player already comes in; `null` when the API did not say. */
export async function findArrivals(): Promise<boolean | null> {
  const [matches, uploads, extension] = await Promise.all([
    findMatches(0),
    findUploads(),
    findExtension(),
  ]);
  return hasArrivals({ matches, uploads, extension });
}
