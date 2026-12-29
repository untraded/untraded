// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** The pages read for long (a report, a match, the sessions, the habits, the progress) and what they
 * are made of. A round's own page is a player's: it has its rules. */
const READ = [
  "app/habits",
  "app/matches/(list)",
  "app/matches/[id]/(overview)",
  "app/progress",
  "app/sessions",
  "components/match",
  "components/progress",
  ...[
    "choice",
    "filter-links",
    "follow-up",
    "habits",
    "key-figures",
    "map-chips",
    "metric-gaps",
    "pager",
    "position-ruler",
    "priorities",
    "reference",
    "report",
    "result-badge",
    "round-mark",
    "round-strip",
    "session-context",
    "session-row",
    "skeleton",
    "ui/fold",
    "ui/panel",
  ].map((name) => `components/${name}.tsx`),
  "app/globals.css",
];

const files = (path: string): string[] =>
  statSync(SRC + path).isDirectory()
    ? readdirSync(SRC + path).flatMap((name) => files(`${path}/${name}`))
    : [path];

describe("the pages read for long", () => {
  it.each(READ.flatMap(files))("%s writes nothing under 13 px", (path) => {
    const source = readFileSync(SRC + path, "utf8");
    // Tailwind's own `text-xs` is 12 px; any other size is written in rem.
    expect(source).not.toMatch(/\btext-xs\b/);
    const sizes = [...source.matchAll(/\btext-\[([\d.]+)rem\]/g)].map(([, rem]) => Number(rem));
    expect(Math.min(1, ...sizes)).toBeGreaterThanOrEqual(0.8125);
    // Nor in a drawing, whose text shrinks with it.
    expect(source).not.toMatch(/\bfontSize=/);
  });
});
