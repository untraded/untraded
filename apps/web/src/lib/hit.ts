// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * For a link or a fold that stands alone, outside a sentence: the height that answers a click goes
 * past its words, 24 px at least and 40 under a finger, and what is around it does not move. It
 * needs that room free above and below: links that may wrap one under the other take `HIT_ROWS`.
 */
export const HIT = "-my-1.5 py-1.5 pointer-coarse:-my-3 pointer-coarse:py-3";

/** For a wrapping row of `HIT` links: under a finger, its lines leave room for both heights. */
export const HIT_ROWS = "pointer-coarse:gap-y-6";
