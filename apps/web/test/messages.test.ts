// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";

/** Every message by its path, with the ICU arguments it takes. */
function flatten(tree: unknown, path = ""): Map<string, string[]> {
  const found = new Map<string, string[]>();
  if (typeof tree === "string") {
    const args = [...tree.matchAll(/\{(\w+)(?:,|\})/g)].map((m) => m[1] ?? "");
    found.set(path, [...new Set(args)].sort());
  } else if (tree && typeof tree === "object") {
    for (const [key, value] of Object.entries(tree)) {
      for (const [k, v] of flatten(value, path ? `${path}.${key}` : key)) found.set(k, v);
    }
  }
  return found;
}

describe("messages", () => {
  const en = flatten(english);
  const fr = flatten(french);

  it("give every advice rule its question to watch a moment with", () => {
    const rules = (found: Map<string, string[]>, path: RegExp) =>
      [...found.keys()].flatMap((key) => path.exec(key)?.[1] ?? []).sort();
    for (const messages of [en, fr]) {
      const known = rules(messages, /^advice\.rules\.(.+)\.label$/);
      expect(known.length).toBeGreaterThan(0);
      expect(rules(messages, /^viewer\.watch\.rules\.(.+)$/)).toEqual(known);
    }
  });

  it("have the same keys in both languages", () => {
    expect([...fr.keys()].sort()).toEqual([...en.keys()].sort());
  });

  it("take the same parameters in both languages", () => {
    for (const [key, args] of en) expect({ key, args: fr.get(key) }).toEqual({ key, args });
  });
});

describe("advice.costLong", () => {
  const fr = createTranslator({ locale: "fr", messages: french, namespace: "advice" });
  const en = createTranslator({ locale: "en", messages: english, namespace: "advice" });

  it("agrees the lost rounds with their number in French", () => {
    expect(fr("costLong", { touched: 3, lost: 1 })).toBe("3 rounds touchés, dont 1 perdu");
    expect(fr("costLong", { touched: 1, lost: 0 })).toBe("1 round touché, dont 0 perdu");
    expect(fr("costLong", { touched: 5, lost: 2 })).toBe("5 rounds touchés, dont 2 perdus");
  });

  it("reads the same in English whatever the count", () => {
    expect(en("costLong", { touched: 1, lost: 1 })).toBe("1 round affected, 1 lost");
    expect(en("costLong", { touched: 4, lost: 2 })).toBe("4 rounds affected, 2 lost");
  });
});
