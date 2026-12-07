// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The whole extension, in real browsers, on a fake FACEIT: `pnpm bench`, or `pnpm bench firefox`.
// Takes a few minutes; not part of CI.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, sleep, until } from "./browsers.mjs";
import { CDN, id, startWorld } from "./world.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const START = { firefox, chrome: chromium };
const wanted = process.argv.slice(2).filter((name) => name in START);

async function bench(target) {
  const folder = mkdtempSync(join(tmpdir(), `untraded-${target}-`));
  const shots = join(folder, "screenshots");
  mkdirSync(shots);
  const world = await startWorld(folder);
  const browser = await START[target](join(root, "dist", target), folder, world.proxyPort);
  console.log(`${browser.name}, files in ${folder}`);
  const shot = (tab, name, scheme) => browser.screenshot(tab, join(shots, `${name}.png`), scheme);
  try {
    let popup = await browser.open(browser.popup);
    const inPopup = (expression) => browser.evaluate(popup, expression);
    const stored = () => inPopup("chrome.storage.local.get()");
    const hidden = (element) => inPopup(`document.getElementById("${element}").hidden`);
    const language = await inPopup("chrome.i18n.getMessage('@@ui_locale')");
    const file = `${language.startsWith("fr") ? "fr" : "en"}/messages.json`;
    const texts = JSON.parse(readFileSync(join(root, "public/_locales", file), "utf8"));
    const says = (key) => texts[key].message;

    const matchTab = async (n) =>
      (
        await until(`match ${n}`, async () =>
          (await browser.tabs()).find(({ url }) => url.endsWith(id(n))),
        )
      ).id;
    const boxSays = (tab, key, ms) =>
      until(
        `box: ${says(key)}`,
        async () => {
          const box = await browser.box(tab);
          return box?.text.includes(says(key)) && box;
        },
        ms,
      );
    const watch = async (n) => {
      const tab = await matchTab(n);
      await boxSays(tab, "click_title", 70_000);
      await browser.click(tab, "#watch");
      if (n === 2) {
        await sleep(500);
        await browser.click(tab, "#human");
      }
      return tab;
    };
    const downloading = () =>
      inPopup(
        "chrome.downloads.search({}).then((all) => all.map(({ id, state }) => ({ id, state })))",
      );
    const cancelAll = async () => {
      for (const item of await downloading()) {
        await inPopup(`chrome.downloads.cancel(${item.id}).catch(() => {}).then(() =>
          chrome.downloads.erase({ id: ${item.id} }))`);
      }
      await until("an empty list", async () => (await downloading()).length === 0);
    };
    /** Ends what a scenario left, and reloads the popup's list. */
    const fresh = async (items) => {
      await inPopup("chrome.runtime.sendMessage({ type: 'stop' })");
      await cancelAll();
      world.reset(items);
      for (const { id: tab, url } of await browser.tabs()) {
        if (url.startsWith("https://www.faceit.com"))
          await browser.evaluate(tab, "void setTimeout(close)").catch(() => {});
      }
      popup = await browser.open(browser.popup);
    };
    const importAll = async () => {
      await until("the list", async () => !(await hidden("import")));
      await browser.click(popup, "#import");
    };
    const scenario = async (name, body) => {
      const start = Date.now();
      await body();
      console.log(`  ok  ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
    };

    await scenario("links from the instance's page", async () => {
      await until("unlinked", async () => !(await hidden("unlinked")));
      await shot(popup, "popup-unlinked-light", "light");
      const site = await browser.open("https://app.untraded.gg/settings");
      const seen = (type) => until(type, () => browser.evaluate(site, `seen.includes("${type}")`));
      await seen("untraded:extension");
      await browser.click(site, "#link");
      await seen("untraded:linked");
      await until("linked", async () => !(await hidden("options")));
      await until(
        "three matches",
        async () => (await inPopup("document.querySelectorAll('#list li').length")) === 3,
      );
      await shot(popup, "popup-matches-light", "light");
      await shot(popup, "popup-matches-dark", "dark");
    });

    await scenario(
      "imports three matches, one behind a captcha, its background script stopped",
      async () => {
        await importAll();
        const first = await matchTab(1);
        await boxSays(first, "click_title");
        await shot(first, "box-click");
        await watch(1);
        await boxSays(await matchTab(2), "notice_sent");
        await browser.stopBackground();
        await watch(2);
        await browser.stopBackground();
        const last = await watch(3);
        await boxSays(last, "done_title");
        await shot(last, "box-done");
        assert.deepEqual(
          world.links.map((link) => link.split("?")[0]),
          [1, 2, 3].map((n) => `https://${CDN}/cs2/${id(n)}-1-1.dem.zst`),
        );
        assert.deepEqual(await downloading(), []);
        assert.deepEqual(readdirSync(browser.downloads), []);
        const left = (await browser.tabs()).filter(({ url }) => url.includes("faceit.com"));
        assert.equal(left.length, 1);
        assert.ok(!JSON.stringify(await stored()).includes("Signature"));
      },
    );

    await scenario("a refusal: the download goes on, and the box says why", async () => {
      await fresh([1]);
      await importAll();
      world.refuse = [429, "quota"];
      const tab = await watch(1);
      await boxSays(tab, "reason_quota");
      await shot(tab, "box-quota");
      assert.deepEqual(
        (await downloading()).map(({ state }) => state),
        ["in_progress"],
      );
      assert.ok(readdirSync(browser.downloads).length > 0);
    });

    await scenario("the instance down: told, then a second click works", async () => {
      await fresh([1, 3]);
      await importAll();
      await boxSays(await matchTab(1), "click_title");
      world.down = true;
      const tab = await watch(1);
      await boxSays(tab, "reason_unreachable");
      assert.equal((await downloading()).length, 1);
      world.down = false;
      await cancelAll();
      await browser.click(tab, "#watch");
      await boxSays(await matchTab(3), "click_title");
      assert.equal(world.links.length, 1);
    });

    await scenario("busy: waits without a click, then asks for one", async () => {
      await fresh([1, 3]);
      await importAll();
      await boxSays(await matchTab(1), "click_title");
      world.refusal = "busy";
      await watch(1);
      const tab = await matchTab(3);
      await boxSays(tab, "busy_title");
      await shot(tab, "box-busy");
      await shot(popup, "popup-run-dark", "dark");
      await browser.stopBackground();
      world.refusal = null;
      await boxSays(tab, "click_title", 70_000);
    });

    await scenario("the box's own buttons", async () => {
      const tab = await matchTab(3);
      const { buttons } = await browser.box(tab);
      const stop = buttons.find(({ label }) => label === says("button_stop"));
      await browser.pressBox(tab, stop);
      await until("no box", async () => (await browser.box(tab)) === null);
      assert.equal((await stored()).run, null);
    });

    await scenario("outside an import: left alone, or always sent", async () => {
      await fresh([]);
      const tab = await browser.open(`https://www.faceit.com/fr/cs2/room/${id(1)}`);
      await browser.click(tab, "#watch");
      await until("a download", async () => (await downloading()).length === 1);
      await sleep(2000);
      assert.deepEqual(
        (await downloading()).map(({ state }) => state),
        ["in_progress"],
      );
      assert.equal(world.links.length, 0);
      await cancelAll();
      await browser.click(popup, "#always");
      await until("always", async () => (await stored()).always);
      await browser.click(tab, "#watch");
      await boxSays(tab, "single_sent");
      assert.equal(world.links.length, 1);
      assert.deepEqual(await downloading(), []);
    });

    if (target === "firefox") {
      await scenario("Firefox: an access taken back is asked again", async () => {
        await fresh([1]);
        const origins = "{ origins: ['https://app.untraded.gg/*', 'https://www.faceit.com/*'] }";
        await inPopup(`chrome.permissions.remove(${origins})`);
        await fresh([1]);
        await until("the question", async () => !(await hidden("access")));
        await shot(popup, "popup-access");
        await browser.click(popup, "#allow");
        await until("granted", () => inPopup(`chrome.permissions.contains(${origins})`));
        await until("the list", async () => !(await hidden("import")));
      });

      await scenario("a self-hosted instance", async () => {
        const home = `http://127.0.0.1:${world.homePort}`;
        // The list may still be loading, and push the button down.
        await until("unlinked", async () => {
          if (!(await hidden("unlinked"))) return true;
          await browser.click(popup, "#unlink");
          await sleep(500);
          return !(await hidden("unlinked"));
        });
        const site = await browser.open(`${home}/settings`);
        await inPopup(`void (manual.open = true, address.value = "${home}")`);
        await browser.click(popup, "#form button");
        await until("allowed", () =>
          inPopup("chrome.permissions.contains({ origins: ['http://127.0.0.1/*'] })"),
        );
        // The page was open before the extension was allowed on it.
        await until("its page", () =>
          browser.evaluate(
            site,
            "(say({ type: 'untraded:hello' }), seen.includes('untraded:extension'))",
          ),
        );
        await browser.click(site, "#link");
        await until("linked", () => browser.evaluate(site, "seen.includes('untraded:linked')"));
        assert.equal((await stored()).instance, home);
        await importAll();
        await watch(1);
        await until("sent", () => world.links.length === 1);
      });
    }
  } finally {
    await browser.close();
  }
}

let failed = false;
for (const target of wanted.length ? wanted : Object.keys(START)) {
  try {
    await bench(target);
  } catch (error) {
    failed = true;
    console.error(`  FAILED  ${error.stack}`);
  }
}
process.exit(failed ? 1 : 0);
