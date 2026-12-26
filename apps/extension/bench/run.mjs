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
import { CDN, id, startWorld, TOKEN } from "./world.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const START = { firefox, chrome: chromium };
/** The oldest first. The most recent ten are the last ten. */
const TWELVE = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
const wanted = process.argv.slice(2).filter((name) => name in START);

async function bench(target) {
  const folder = mkdtempSync(join(tmpdir(), `untraded-${target}-`));
  const shots = join(folder, "screenshots");
  mkdirSync(shots);
  const world = await startWorld(folder);
  const browser = await START[target](join(root, "dist", target), folder, world.proxyPort);
  console.log(`${browser.name}, files in ${folder}`);
  const shot = async (tab, name) => {
    for (const scheme of ["light", "dark"]) {
      await browser.screenshot(tab, join(shots, `${name}-${scheme}.png`), scheme);
    }
  };
  try {
    let popup = await browser.open(browser.popup);
    const inPopup = (expression) => browser.evaluate(popup, expression, true);
    const stored = () => inPopup("chrome.storage.local.get()");
    const hidden = (element) => inPopup(`document.getElementById("${element}").hidden`);
    const language = await inPopup("chrome.i18n.getMessage('@@ui_locale')");
    const file = `${language.startsWith("fr") ? "fr" : "en"}/messages.json`;
    const texts = JSON.parse(readFileSync(join(root, "public/_locales", file), "utf8"));
    const says = (key, value = "") => texts[key].message.replace("$1", value).replace(/\s+/g, " ");

    const matchTab = async (n) =>
      (
        await until(`match ${n}`, async () =>
          (await browser.tabs()).find(({ url }) => url.endsWith(id(n))),
        )
      ).id;
    const boxSays = (tab, key, ms, value) =>
      until(
        `box: ${says(key, value)}`,
        async () => {
          const box = await browser.box(tab);
          return box?.text.includes(says(key, value)) && box;
        },
        ms,
      );
    /** What a page of the instance heard of the imports it asked for. */
    const started = (site) =>
      browser.evaluate(site, "heard.filter(({ type }) => type === 'untraded:started')");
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
    const screen = (name) => until(`the screen: ${name}`, async () => !(await hidden(name)));
    const badge = () => inPopup("chrome.action.getBadgeText({})");
    const openTabs = async () =>
      (await browser.tabs()).filter(({ url }) => url.startsWith("https://www.faceit.com"));
    /** Ends what a scenario left, and reloads the popup's list. */
    const fresh = async (items) => {
      await inPopup("chrome.runtime.sendMessage({ type: 'stop' })");
      await inPopup("chrome.runtime.sendMessage({ type: 'dismiss' })");
      await inPopup("chrome.runtime.sendMessage({ type: 'always', on: false })");
      await inPopup("chrome.storage.local.set({ single: null })"); // told on every FACEIT page
      await cancelAll();
      world.reset(items);
      for (const { id: tab } of await openTabs()) await browser.closeTab(tab);
      popup = await browser.open(browser.popup);
    };
    const importAll = async () => {
      await until("the list", () => inPopup("!!document.querySelector('#do-all')"));
      await browser.click(popup, "#do-all");
    };
    const scenario = async (name, body) => {
      const start = Date.now();
      await body();
      console.log(`  ok  ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
    };

    await scenario("links from the instance's page", async () => {
      await screen("unlinked");
      await shot(popup, "popup-1-unlinked");
      await browser.click(popup, "#gear");
      await screen("settings");
      assert.equal(await inPopup("document.activeElement.id"), "back");
      await inPopup("void (manual.open = true)");
      await shot(popup, "popup-5-settings-unlinked");
      await browser.click(popup, "#back");
      await screen("unlinked");
      assert.equal(await inPopup("document.activeElement.id"), "gear");
      const site = await browser.open("https://app.untraded.gg/settings");
      const seen = (type) => until(type, () => browser.evaluate(site, `seen.includes("${type}")`));
      await seen("untraded:extension");
      // Until it is linked, its theme is nothing to the extension.
      await browser.evaluate(site, "void (document.documentElement.dataset.theme = 'light')");
      await sleep(500);
      assert.ok(!(await stored()).theme);
      // A script alone links nothing: nobody clicked in this page.
      await browser.evaluate(site, `void say({ type: "untraded:link", token: "${TOKEN}" })`);
      await sleep(1000);
      assert.ok(!(await stored()).token);
      await browser.click(site, "#link");
      await seen("untraded:linked");
      // Offered once, and decided by the player.
      await screen("offer");
      assert.equal((await stored()).always ?? false, false);
      await inPopup("chrome.storage.local.set({ theme: null })");
      await shot(popup, "popup-1-offer");
      await browser.click(popup, "#offer-no");
      await screen("ready");
      assert.deepEqual([(await stored()).always, (await stored()).asked], [false, true]);
      await until("the badge", async () => (await badge()) === "3");
      await until("three matches", () =>
        inPopup("document.getElementById('ready-count').textContent === '3'"),
      );
      assert.equal(await inPopup("document.querySelectorAll('#ready-actions button').length"), 1);
      assert.equal(await inPopup("getComputedStyle(document.body).fontSize"), "14px");
      const font = "document.fonts.load('14px \"IBM Plex Sans\"').then((all) => all.length)";
      assert.equal(await inPopup(font), 1);
      await browser.closeTab(site);
    });

    await scenario("follows the theme chosen on the instance", async () => {
      const site = await browser.open("https://app.untraded.gg/");
      const theme = (value) =>
        browser.evaluate(
          site,
          value
            ? `void (document.documentElement.dataset.theme = "${value}")`
            : "void (delete document.documentElement.dataset.theme)",
        );
      const background = () =>
        inPopup("getComputedStyle(document.documentElement).backgroundColor");
      await theme("dark");
      await until("dark", async () => (await background()) === "rgb(22, 24, 25)");
      await theme("light");
      await until("light", async () => (await background()) === "rgb(237, 240, 243)");
      popup = await browser.open(browser.popup);
      assert.equal(await background(), "rgb(237, 240, 243)"); // at once
      await browser.closeTab(site);
    });

    await scenario("shows the site's theme when the popup's browser says otherwise", async () => {
      // The player left the choice to the browser, which gives its pages one theme and its popup
      // the other.
      const site = await browser.open("https://app.untraded.gg/");
      const dark = "matchMedia('(prefers-color-scheme: dark)').matches";
      // Back from a choice of their own.
      await browser.evaluate(site, "void (document.documentElement.dataset.theme = 'light')");
      await until("light", async () => (await stored()).theme === "light");
      await browser.evaluate(site, "void (delete document.documentElement.dataset.theme)");
      for (const [scheme, colour] of [
        ["dark", "rgb(22, 24, 25)"],
        ["light", "rgb(237, 240, 243)"],
      ]) {
        const shown = await browser.opposite(site, popup, scheme);
        await until(`a ${scheme} page`, async () =>
          scheme === "dark" ? browser.evaluate(site, dark) : !(await browser.evaluate(site, dark)),
        );
        await until(
          "an opposite popup",
          async () => (await inPopup(`${shown}.${dark}`)) === (scheme === "light"),
        );
        await until(`a ${scheme} popup`, () =>
          inPopup(
            `${shown}.getComputedStyle(${shown}.document.documentElement).backgroundColor === "${colour}"`,
          ),
        );
        await browser.alike(site, popup);
      }
      await browser.closeTab(site);
    });

    await scenario("takes over from version 0.1.0", async () => {
      await fresh([1, 3]);
      const { instance, token } = await stored();
      const todo = [1, 3].map((n) => ({
        id: id(n),
        url: `https://www.faceit.com/fr/cs2/room/${id(n)}`,
        map: null,
        finished: null,
      }));
      const old = {
        ...{ instance, token, always: false, ended: null, sent: [], single: null },
        run: { todo, total: 2, sent: 0, phase: "click", notice: null, touched: Date.now() },
      };
      await inPopup(
        `chrome.storage.local.clear().then(() => chrome.storage.local.set(${JSON.stringify(old)}))`,
      );
      await browser.stopBackground();
      popup = await browser.open(browser.popup);
      await screen("run");
      await browser.click(popup, "#resume");
      await watch(1);
      await matchTab(3);
      assert.equal(world.links.length, 1);
    });

    await scenario("says what is ready, or why nothing is", async () => {
      await fresh(TWELVE);
      await until("two choices", () => inPopup("!!document.querySelector('#do-recent')"));
      await shot(popup, "popup-2-ready");
      await browser.click(popup, "#gear");
      await shot(popup, "popup-5-settings");
      world.slow = 4000;
      popup = await browser.open(browser.popup);
      await screen("ready");
      await shot(popup, "popup-2-loading");
      const reload = async (change, name) => {
        world.reset([1]);
        Object.assign(world, change);
        popup = await browser.open(browser.popup);
        await screen("ready");
        await until("an answer", () =>
          inPopup(`!document.getElementById("ready-title").textContent.endsWith("…")`),
        );
        await shot(popup, `popup-2-${name}`);
      };
      await reload({}, "one");
      await reload({ items: [1, 3, 4] }, "three");
      await reload({ refusal: "busy" }, "busy");
      await reload({ refusal: "quota" }, "quota");
      await reload({ refusal: "consent" }, "consent");
      await reload({ down: true }, "down");
      await reload({ items: [] }, "empty");
      await reload({ items: [], faceit: "unavailable" }, "faceit-unavailable");
      world.reset([1]);
      await browser.click(popup, "#do-retry");
      await until("the list again", () => inPopup("!!document.querySelector('#do-all')"));
    });

    await scenario("imports the ten most recent, a tab closed at each step", async () => {
      await fresh(TWELVE);
      await until("two choices", () => inPopup("!!document.querySelector('#do-recent')"));
      await browser.click(popup, "#do-recent");
      const first = await matchTab(10);
      await boxSays(first, "keep_tab");
      assert.deepEqual(
        (await stored()).run.todo.map((match) => match.id),
        TWELVE.slice(2).map(id),
      );
      await until("the badge", async () => (await badge()) === "1/10");
      await shot(popup, "popup-3-run-click");
      // Closed while a click is awaited: the import waits, and opens it again.
      await browser.closeTab(first);
      await until("no tab", async () => (await openTabs()).length === 0);
      assert.equal((await stored()).run.phase, "click");
      await browser.click(popup, "#resume");
      // Closed while the link is on its way: the demo is sent all the same.
      await boxSays(await matchTab(10), "click_title");
      world.slow = 1500; // less than Firefox waits here before it stops the background script
      await browser.click(await matchTab(10), "#watch");
      await boxSays(await matchTab(10), "sending_title");
      await shot(await matchTab(10), "box-2-sending");
      await shot(popup, "popup-3-run-sending");
      await browser.closeTab(await matchTab(10));
      const second = await matchTab(9);
      assert.equal(world.links.length, 1);
      await until("the badge", async () => (await badge()) === "2/10");
      await boxSays(second, "notice_sent");
      await shot(second, "box-1-click-after");
      await shot(popup, "popup-3-run-after");
      // Left open: once the demo is taken, it says that it closes by itself, and does.
      await browser.click(second, "#watch");
      await boxSays(second, "opening_check");
      await shot(second, "box-3-sent");
      await shot(popup, "popup-3-run-sent");
      const third = await matchTab(8);
      await until("one tab", async () => (await openTabs()).length === 1);
      world.slow = 0;
      await boxSays(third, "click_title");
      // Taken elsewhere on FACEIT.
      await browser.evaluate(third, "void history.pushState(null, '', '/fr/home')");
      await boxSays(third, "away_title");
      await shot(third, "box-1-away");
      await browser.click(popup, "#stop");
      await screen("end");
      await until("the rest", () => inPopup("!document.getElementById('end-more').hidden"));
      await shot(popup, "popup-4-end-stopped");
      await until("the badge: those that wait", async () => (await badge()) === "10");
      await browser.click(popup, "#end-more");
      await screen("ready");
      await until("ten left", () =>
        inPopup("document.getElementById('ready-count').textContent === '10'"),
      );
    });

    await scenario("shows 64 matches, and stops at the day's limit", async () => {
      await fresh(Array.from({ length: 64 }, (_, i) => i + 11));
      await until("64 matches", () =>
        inPopup("document.getElementById('ready-count').textContent === '64'"),
      );
      await shot(popup, "popup-2-many");
      await importAll();
      // The ten most recent first: 65 to 74.
      await watch(65);
      await watch(66);
      await boxSays(await matchTab(67), "click_title");
      assert.equal((await stored()).run.todo.length, 62);
      await shot(await matchTab(67), "box-1-many");
      await shot(popup, "popup-3-run-many");
      // A demo FACEIT no longer has.
      await sleep(1500); // sooner, it would pass for a double click
      await browser.click(popup, "#skip");
      await boxSays(await matchTab(68), "click_title");
      world.refusal = "quota";
      const tab = await watch(68);
      await boxSays(tab, "reason_quota");
      const { ended } = await stored();
      assert.deepEqual([ended.why, ended.sent, ended.left], ["quota", 3, 61]);
      await shot(tab, "box-5-limit");
      await screen("end");
      await until("the rest", () => inPopup("!!document.getElementById('end-left').textContent"));
      assert.ok(await hidden("end-more"));
      await shot(popup, "popup-4-end-limit");
      // Tomorrow: the match skipped comes last.
      await fresh([67, 69, 70]);
      await importAll();
      await matchTab(69);
    });

    await scenario(
      "imports three matches, one behind a captcha, its background script stopped",
      async () => {
        await fresh([1, 2, 3]);
        await importAll();
        const first = await matchTab(1);
        await boxSays(first, "click_title");
        await shot(first, "box-1-click");
        await watch(1);
        await boxSays(await matchTab(2), "notice_sent");
        await browser.stopBackground();
        await watch(2);
        await browser.stopBackground();
        const last = await watch(3);
        await boxSays(last, "done_title");
        await shot(last, "box-4-done");
        await screen("end");
        await shot(popup, "popup-4-end-done");
        assert.equal(await badge(), "");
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

    await scenario("starts from the site, on a click there and not without", async () => {
      await fresh([1, 3]);
      const site = await browser.open("https://app.untraded.gg/upload");
      const hello = await until("an answer", () =>
        browser.evaluate(site, "heard.find(({ type }) => type === 'untraded:extension')"),
      );
      assert.deepEqual(hello.can, ["start"]);
      // A script alone: nobody clicked in this page.
      await browser.evaluate(site, "void say({ type: 'untraded:start', link: mark })");
      await sleep(2000);
      assert.deepEqual(await started(site), []);
      assert.equal((await stored()).run, null);
      const ok = { type: "untraded:started", ok: true, reason: null };
      // The page of another account.
      await browser.evaluate(site, "void (window.right = mark, mark = 'fedcba9876543210')");
      await browser.click(site, "#start");
      await until("a refusal", async () => (await started(site)).length === 1);
      assert.deepEqual(await started(site), [{ ...ok, ok: false, reason: "other_link" }]);
      assert.equal((await openTabs()).length, 0);
      await browser.evaluate(site, "void (mark = right, heard.length = 0)");
      await browser.click(site, "#start");
      const first = await matchTab(1);
      await boxSays(first, "click_title");
      await until("told", async () => (await started(site)).length === 1);
      assert.deepEqual(await started(site), [ok]);
      assert.equal((await stored()).run.total, 2);
      // Again: the same tab, not another import.
      await browser.click(site, "#start");
      await until("told again", async () => (await started(site)).length === 2);
      assert.equal((await openTabs()).length, 1);
      assert.equal(await matchTab(1), first);
      await watch(1);
      await watch(3);
      await until("the end", async () => (await stored()).ended?.why === "done");
      assert.equal(world.links.length, 2);
      // Nothing left. A page has a tab opened every 5 s at most, and is told to wait otherwise.
      await sleep(5000);
      await browser.click(site, "#start");
      await until("a reason", async () => (await started(site)).length === 3);
      assert.deepEqual((await started(site))[2], { ...ok, ok: false, reason: "nothing" });
      await browser.closeTab(site);
    });

    await scenario("a best-of-three: its three maps on the same tab, then the next", async () => {
      await fresh([1, 3]);
      world.maps = { [id(1)]: 3 };
      await importAll();
      const tab = await matchTab(1);
      await watch(1);
      const clicked = Date.now();
      await boxSays(tab, "click_map_title", 40_000, 2);
      // The map just sent, clicked again: dropped, as for any match, within 15 s. So before the
      // captures, which may take longer.
      await browser.click(tab, "#watch");
      const after = `${Date.now() - clicked} ms after the first click`;
      await sleep(2000);
      assert.equal(world.links.length, 1, after);
      assert.deepEqual(await downloading(), []);
      await boxSays(tab, "notice_sent");
      await shot(tab, "box-1-map");
      await shot(popup, "popup-3-run-map");
      assert.equal(await badge(), "1/2");
      await browser.stopBackground();
      await browser.click(tab, "#watch2");
      await boxSays(tab, "click_map_title", 40_000, 3);
      await browser.click(tab, "#watch3");
      const last = await matchTab(3);
      await boxSays(last, "click_title");
      await until("one tab", async () => (await openTabs()).length === 1);
      const { run } = await stored();
      assert.deepEqual([run.sent, run.total, run.todo.length], [1, 2, 1]);
      assert.deepEqual(
        world.links.map((link) => link.split("?")[0]),
        [1, 2, 3].map((map) => `https://${CDN}/cs2/${id(1)}-${map}-1.dem.zst`),
      );
      assert.deepEqual(await downloading(), []);
      await watch(3);
      await until("the end", async () => (await stored()).ended?.why === "done");
      assert.equal((await stored()).ended.sent, 2);
    });

    await scenario("a refusal: the download goes on, and the box says why", async () => {
      await fresh([1]);
      await importAll();
      world.refuse = [429, "quota"];
      const tab = await watch(1);
      await boxSays(tab, "reason_quota");
      await shot(tab, "box-5-quota");
      await screen("end");
      await shot(popup, "popup-4-end-quota");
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
      await shot(tab, "box-5-error");
      await shot(popup, "popup-3-run-error");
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
      await shot(tab, "box-5-busy");
      await shot(popup, "popup-3-run-busy");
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
      // Not a match just sent: that would pass for a double click.
      const tab = await browser.open(`https://www.faceit.com/fr/cs2/room/${id(5)}`);
      await browser.click(tab, "#watch");
      await until("a download", async () => (await downloading()).length === 1);
      await sleep(2000);
      assert.deepEqual(
        (await downloading()).map(({ state }) => state),
        ["in_progress"],
      );
      assert.equal(world.links.length, 0);
      await cancelAll();
      await browser.click(popup, "#gear");
      await browser.click(popup, "#always");
      await until("always", async () => (await stored()).always);
      await browser.click(tab, "#watch");
      await boxSays(tab, "close_tab");
      assert.equal(world.links.length, 1);
      assert.deepEqual(await downloading(), []);
    });

    await scenario("a match that waits: its page says a click is enough, if it is", async () => {
      await fresh([1, 3]);
      await until("the badge", async () => (await badge()) === "2");
      const room = `https://www.faceit.com/fr/cs2/room/${id(3)}`;
      const tab = await browser.open(room);
      await sleep(1500);
      assert.equal(await browser.box(tab), null); // a click would only download
      await browser.click(popup, "#gear");
      await browser.click(popup, "#always");
      await boxSays(tab, "offer_title");
      await shot(tab, "box-0-offer");
      await browser.click(tab, "#watch");
      await boxSays(tab, "sent_title");
      await shot(tab, "box-0-offer-sent");
      assert.equal(world.links.length, 1);
      assert.deepEqual(await downloading(), []);
      await until("the badge", async () => (await badge()) === "1");
      assert.equal((await stored()).run, null);
    });

    if (target === "firefox") {
      await scenario("Firefox: an access taken back is asked again", async () => {
        await fresh([1]);
        const origins = "{ origins: ['https://app.untraded.gg/*', 'https://www.faceit.com/*'] }";
        await inPopup(`chrome.permissions.remove(${origins})`);
        await fresh([1]);
        await screen("access");
        await shot(popup, "popup-6-access");
        await browser.click(popup, "#allow");
        await until("granted", () => inPopup(`chrome.permissions.contains(${origins})`));
        await screen("ready");
      });
    }

    await scenario("unlinks, and says that the site does not know", async () => {
      await fresh([1]);
      await until("the badge", async () => (await badge()) === "1");
      await browser.click(popup, "#gear");
      await browser.click(popup, "#unlink");
      await screen("left");
      await inPopup("chrome.storage.local.set({ theme: null })");
      await shot(popup, "popup-7-left");
      await until("no badge", async () => (await badge()) === "");
      await browser.click(popup, "#left-close");
      await screen("unlinked");
      // The site's button says so too.
      const site = await browser.open("https://app.untraded.gg/upload");
      await until("its script", () =>
        browser.evaluate(site, "seen.includes('untraded:extension')"),
      );
      await browser.click(site, "#start");
      await until("a reason", async () => (await started(site)).length === 1);
      assert.equal((await started(site))[0].reason, "other_link");
      assert.equal((await openTabs()).length, 0);
      await browser.closeTab(site);
    });

    if (target === "firefox") {
      await scenario("a self-hosted instance", async () => {
        const home = `http://127.0.0.1:${world.homePort}`;
        const site = await browser.open(`${home}/settings`);
        await browser.click(popup, "#gear");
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
        await screen("offer");
        await browser.click(popup, "#offer-no");
        await screen("ready");
        // The public site is not its instance any more: no answer there.
        const other = await browser.open("https://app.untraded.gg/upload");
        await until("a page", () => browser.evaluate(other, "seen.includes('untraded:extension')"));
        await browser.click(other, "#start");
        await sleep(2000);
        assert.deepEqual(await started(other), []);
        assert.equal((await openTabs()).length, 0);
        await browser.closeTab(other);
        await browser.click(site, "#start");
        await watch(1);
        await until("sent", () => world.links.length === 1);
        assert.deepEqual(
          (await started(site)).map(({ ok }) => ok),
          [true],
        );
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
