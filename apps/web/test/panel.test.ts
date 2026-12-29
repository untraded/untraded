// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a panel holds starts under its title, on every page: no row, note or box brings an inset of
// its own, and nothing but a field or a choice has a frame.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { panelBody } from "../src/components/ui/panel";

const src = fileURLToPath(new URL("../src", import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .map((path) => path.replaceAll("\\", "/"))
  // The viewer, the team's radar and the landing page lay out pictures, not panels.
  .filter(
    (path) =>
      path.endsWith(".tsx") &&
      !/components\/(replay|relief|landing)|round-overlay|round-selection|\/rounds\//.test(path),
  );
/** Every class list of the site with where it is. */
const lists = files.flatMap((path) =>
  [...readFileSync(`${src}/${path}`, "utf8").matchAll(/["`]([^"`\n]*\s[^"`\n]*)["`]/g)].map(
    (m) => ({
      path,
      classes: (m[1] ?? "").split(/\s+/),
    }),
  ),
);

describe("a panel", () => {
  it("drops the side padding a page asks for, flush or not", () => {
    for (const flush of [true, false]) {
      expect(panelBody(flush, "flex px-4 sm:px-5").split(" ")).toEqual(
        expect.arrayContaining(["flex", "px-0", "sm:px-0"]),
      );
      expect(panelBody(flush, "px-4")).not.toContain("px-4");
    }
  });

  it("has rows that start where its title does", () => {
    const inset = lists.filter(
      ({ classes }) =>
        classes.includes("border-line-soft") &&
        classes.some((c) => /^p[lx]-(3|3\.5|4|5)$/.test(c)) &&
        !classes.some((c) => c.startsWith("-mx-")),
    );
    expect(inset).toEqual([]);
  });

  it("holds no framed note", () => {
    const framed = lists.filter(
      ({ classes }) =>
        classes.includes("border") &&
        classes.some((c) => /^p(x|y)?-/.test(c)) &&
        (classes.includes("rounded-lg") || classes.includes("border-dashed")),
    );
    expect(framed).toEqual([]);
  });
});
