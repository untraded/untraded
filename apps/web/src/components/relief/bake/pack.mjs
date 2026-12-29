// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Packs the outlines of `outlines.py` into `public/relief/<map>.json`: per slab, its rings
// (delta-coded points, in eighths of a radar pixel) and the triangles of its top.
//
//   node pack.mjs <outlines.json> <public/relief> <path of earcut's module>
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const [from, to, lib] = process.argv.slice(2);
const { default: earcut } = await import(pathToFileURL(lib).href);
for (const [map, { box, slabs }] of Object.entries(JSON.parse(readFileSync(from, "utf8")))) {
  const out = slabs.map((groups) => {
    const rings = [];
    const tops = [];
    let base = 0;
    for (const group of groups) {
      const holes = [];
      let n = 0;
      for (const ring of group) {
        if (n) holes.push(n / 2);
        n += ring.length;
      }
      for (const i of earcut(group.flat(), holes)) tops.push(base + i);
      base += n / 2;
      for (const ring of group) {
        rings.push(ring.map((v, i) => (i < 2 ? v : v - ring[i - 2])));
      }
    }
    return { rings, tops: tops.map((v, i) => (i ? v - tops[i - 1] : v)) };
  });
  const text = `${JSON.stringify({ map, box, slabs: out })}\n`;
  writeFileSync(`${to}/${map}.json`, text);
  console.log(map, text.length, gzipSync(text).length, out.map((s) => s.tops.length / 3).join(" "));
}
