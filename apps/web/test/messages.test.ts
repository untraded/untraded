// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { askedKeys } from "./message-keys";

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

  it("have every key the site asks for", () => {
    const known = [...en.keys()].map((key) => `${key}.`);
    const src = fileURLToPath(new URL("../src", import.meta.url));
    let seen = 0;
    const missing = globSync("**/*.{ts,tsx}", { cwd: src }).flatMap((file) =>
      askedKeys(readFileSync(`${src}/${file}`, "utf8")).flatMap(({ namespaces, key }) => {
        seen++;
        // A message, or a branch of them (`t.raw`).
        const pattern = `(?:${namespaces.join("|")}).${key}.`
          .replaceAll(".", "\\.")
          .replaceAll("*", ".+");
        const asked = new RegExp(`^${pattern}`);
        return known.some((message) => asked.test(message)) ? [] : [`${file}: ${key}`];
      }),
    );
    expect(missing).toEqual([]);
    // The scan still reads the pages.
    expect(seen).toBeGreaterThan(1000);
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

describe("a figure's zone", () => {
  // The gap beside it is signed as the number moves, lower being better for some metrics: the word
  // must judge, never say "above" or "below".
  it("judges in both languages", () => {
    for (const [{ sessions, match }, worse, better] of [
      [french, /moins bien/i, /mieux/i],
      [english, /worse/i, /better/i],
    ] as const) {
      for (const zone of [sessions.zone, match.self.zone]) {
        expect([zone[0], zone[1]].every((word) => worse.test(word))).toBe(true);
        expect([zone[3], zone[4]].every((word) => better.test(word))).toBe(true);
      }
    }
  });
});

describe("the advice on trades", () => {
  // A trade counts within 5 seconds (`terms.text.trade`), and an untraded death is not traded: a
  // shorter delay would contradict the figure, and trading others would answer another problem.
  it("gives no delay of its own, and works both ways", () => {
    for (const { actions, terms } of [french, english]) {
      expect(terms.text.trade).toContain("5 second");
      for (const how of [actions.adjust.trade_distance.how, actions.drill.trade_timing.how]) {
        expect(how).not.toMatch(/second/i);
      }
    }
    expect(french.actions.adjust.trade_distance.how).toContain("l'un sorte");
    expect(english.actions.adjust.trade_distance.how).toContain("either of you");
  });
});

describe("match.review", () => {
  it("names each button after its own words, with how many rounds", () => {
    const fr = createTranslator({ locale: "fr", messages: french, namespace: "match" });
    const button = fr("review.button", { round: 3, count: 9 });
    expect(button).toBe("Revoir le round 3 (1 sur 9)");
    expect(fr("review.button", { round: 3, count: 1 })).toBe("Revoir le round 3");
    expect(
      fr("review.label", { button, name: "Trades manqués", side: "CT", result: "perdu" }),
    ).toBe("Revoir le round 3 (1 sur 9) : Trades manqués, CT, perdu");
  });
});
