// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { LaterPlace } from "@/components/later-place";
import { isDocument } from "@/lib/document-request";

/** Long enough for the server to write what stands before (a few turns of its loop), too short to
 * be seen. */
const TURN_MS = 20;

/** Resolves once what the page renders at the same time is written: what waits for it comes after on
 * the wire. */
export const written = () => new Promise<void>((done) => setTimeout(done, TURN_MS));

/**
 * What stands under the first screen: sent after it, in the same answer, so that a slow line shows
 * the first screen without waiting for the rest. Only when the page is opened as a document: a move
 * inside the site shows it whole. One per page, never one inside another: React puts 300 ms between
 * two reveals.
 */
export function Later({ children }: { children: ReactNode }) {
  return (
    <LaterPlace>
      <After>{children}</After>
    </LaterPlace>
  );
}

async function After({ children }: { children: ReactNode }) {
  if (await isDocument()) await written();
  return children;
}
