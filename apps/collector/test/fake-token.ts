// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** Not real accounts: below the first SteamID64 there is (76561197960265728). */
export const BOT = "76561190000200001";
export const OTHER_BOT = "76561190000200002";

const DAY_S = 24 * 3600;
export const DAY_MS = DAY_S * 1000;
/** The tests' today: 2026-01-01. Tokens are dated in days from it. */
export const TODAY = Date.UTC(2026, 0, 1);

/** A token shaped like Steam's, unsigned: `issued` and `expires` in days from TODAY. */
export function fakeToken(
  issued: number,
  expires: number,
  { sub = BOT, ...claims }: Record<string, unknown> = {},
): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const at = (days: number) => TODAY / 1000 + days * DAY_S;
  const payload = {
    iss: "steam",
    sub,
    aud: ["client", "web", "renew", "derive"],
    iat: at(issued),
    exp: at(expires),
    ...claims,
  };
  return [encode({ typ: "JWT", alg: "EdDSA" }), encode(payload), "fake-signature"].join(".");
}
