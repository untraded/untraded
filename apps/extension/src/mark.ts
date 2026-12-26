// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The mark of a link, as the instance's database computes it (migration 0040): the page hands over
// the one of the account signed in there, and an import starts only if the token here has the same.
// It opens nothing, and the page is never told this one.

const MARK = /^[0-9a-f]{16}$/;

export const isMark = (value: unknown): value is string =>
  typeof value === "string" && MARK.test(value);

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const markOf = async (token: string): Promise<string> =>
  (await sha256(`untraded-link:${await sha256(token)}`)).slice(0, 16);

/** Never true for want of one on either side. */
export const sameLink = async (mark: unknown, token: string | null): Promise<boolean> =>
  token !== null && isMark(mark) && mark === (await markOf(token));
