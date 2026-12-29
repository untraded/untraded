// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Saves a picture of each map's bare model, light and dark, for the first paint of a stage:
//   node stills.mjs <esbuild> <puppeteer-core folder> <chrome> [running site] [map]
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const [esbuild, puppet, chrome, site = "http://localhost:3022", only = ""] = process.argv.slice(2);
const here = import.meta.dirname;
const src = `${here}/../../..`;
const out = `${src}/../public/relief/stills`;
const code = execFileSync(esbuild, [
  `${here}/still-page.ts`,
  "--bundle",
  "--format=iife",
  `--alias:@=${src}`,
]).toString();
const puppeteer = createRequire(`${puppet}/package.json`)("puppeteer-core");

const maps = "ancient anubis cache dust2 inferno mirage nuke overpass train vertigo".split(" ");

mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: chrome,
  args: ["--ignore-gpu-blocklist", "--use-angle=d3d11"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1700 });
  // Any page of the site will do: the models are fetched from it.
  await page.goto(`${site}/relief/de_cache.json`);
  await page.evaluate(code);
  for (const map of maps.map((name) => `de_${name}`)) {
    if (!map.includes(only)) continue;
    for (const tone of ["dark", "light"]) {
      const order = { map, tone, width: 720, height: 600 };
      const url = await page.evaluate((o) => window.still(o), order);
      const data = Buffer.from(url.split(",")[1], "base64");
      writeFileSync(`${out}/${map}-${tone}.webp`, data);
      console.log(map, tone, data.length);
    }
  }
} finally {
  await browser.close();
}
