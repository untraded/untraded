// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The match the layout read to ask for its map's picture, handed to the page's loading state: with
// it, the first bytes of a match opened as a document hold its real header, and the picture has its
// tag as soon as it is there. Held for the request alone. A link that prefetches the page, or a move
// inside the site, reads no match for it: the loading state then keeps its placeholder.
import { cache } from "react";
import type { MatchDetail } from "./api";

const held = cache((): { match: MatchDetail | null } => ({ match: null }));

/** Keeps the match for `knownMatch`, and gives it back. */
export function holdMatch(match: MatchDetail | null): MatchDetail | null {
  held().match = match;
  return match;
}

/** The match, when it came before the first bytes left. Asks for nothing. */
export const knownMatch = (): MatchDetail | null => held().match;
