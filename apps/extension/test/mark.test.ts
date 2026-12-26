// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, test } from "vitest";
import { isMark, markOf, sameLink } from "../src/mark";

// The API's test has this pair too, against the database: `apps/api/tests/test_extension.py`.
const TOKEN = "utx_0123456789012345678901234567890123456789abc";
const MARK = "acace68be9a7c9c1";

describe("the mark of a link", () => {
  test("is the one the instance computes", async () => {
    expect(await markOf(TOKEN)).toBe(MARK);
    expect(await sameLink(MARK, TOKEN)).toBe(true);
  });

  test("is never the same for want of one, nor for a part of it", async () => {
    for (const mark of [null, undefined, "", MARK.slice(1), `${MARK}0`, MARK.toUpperCase(), [MARK]])
      expect(await sameLink(mark, TOKEN)).toBe(false);
    for (const mark of [null, undefined, "", MARK]) expect(await sameLink(mark, null)).toBe(false);
    expect(isMark(MARK)).toBe(true);
  });
});
