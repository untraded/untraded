// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Firefox (WebDriver BiDi) and Chromium (DevTools protocol), each on a throwaway profile, behind
// the bench's proxy. Both give the same few actions: list the tabs, open one, run a script in it,
// click as a player does, read the box (closed to the page), stop the background script.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what, check, ms = 40_000) {
  const limit = Date.now() + ms;
  let last;
  while (Date.now() < limit) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(200);
  }
  throw new Error(`never: ${what} (${JSON.stringify(last)})`);
}

function findBinary(variable, candidates) {
  const found = [process.env[variable], ...candidates].find((path) => path && existsSync(path));
  if (!found) throw new Error(`set ${variable} to the browser's executable`);
  return found;
}

/** A port nobody uses: never the one of a browser already open. */
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function connect(url) {
  const socket = await new Promise((resolve, reject) => {
    const opening = new WebSocket(url);
    opening.onopen = () => resolve(opening);
    opening.onerror = () => reject(new Error(`cannot reach ${url}`));
  });
  let last = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    if (message.error) call.reject(new Error(`${call.method}: ${JSON.stringify(message)}`));
    else call.resolve(message.result);
  };
  return (method, params = {}, more = {}) =>
    new Promise((resolve, reject) => {
      last += 1;
      waiting.set(last, { resolve, reject, method });
      socket.send(JSON.stringify({ id: last, method, params, ...more }));
    });
}

/** The box, from what each protocol says of the page's nodes: its look, its words, its buttons. */
function readBox(nodes) {
  const section = nodes.find((node) => node.name === "section");
  if (!section || section.hidden) return null;
  const words = (node) => node.text ?? node.children.map(words).join(" ");
  const all = (node) => [node, ...(node.children ?? []).flatMap(all)];
  const buttons = all(section).filter((node) => node.name === "button");
  return {
    tone: section.className,
    text: words(section).replace(/\s+/g, " ").trim(),
    buttons: buttons.map((node) => ({ label: words(node).trim(), node: node.node })),
  };
}

const THEME_PREFS = ["layout.css.prefers-color-scheme.content-override", "ui.systemUsesDarkTheme"];

export async function firefox(extension, folder, proxyPort) {
  const binary = findBinary("FIREFOX_BIN", [
    "C:/Program Files/Mozilla Firefox/firefox.exe",
    "/usr/bin/firefox",
    "/Applications/Firefox.app/Contents/MacOS/firefox",
  ]);
  const uuid = "11111111-2222-4333-8444-555555555555";
  const profile = join(folder, "profile");
  const downloads = join(folder, "downloads");
  mkdirSync(profile, { recursive: true });
  mkdirSync(downloads, { recursive: true });
  const prefs = {
    "browser.download.dir": downloads,
    "browser.download.folderList": 2,
    "browser.helperApps.neverAsk.saveToDisk": "application/octet-stream",
    "datareporting.policy.dataSubmissionEnabled": false,
    // Stopped after 2 s instead of 30: every scenario runs with a background script that comes
    // and goes.
    "extensions.background.idle.timeout": 2000,
    "extensions.openPopupWithoutUserGesture.enabled": true,
    "extensions.webextensions.uuids": JSON.stringify({ "faceit@untraded.gg": uuid }),
    "extensions.webextOptionalPermissionPrompts": false,
    "network.proxy.type": 1,
    "network.proxy.ssl": "127.0.0.1",
    "network.proxy.ssl_port": proxyPort,
    "network.proxy.http": "127.0.0.1",
    "network.proxy.http_port": proxyPort,
  };
  const lines = Object.entries(prefs).map(
    ([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`,
  );
  writeFileSync(join(profile, "user.js"), lines.join("\n"));
  const port = await freePort();
  const child = spawn(
    binary,
    ["-headless", "-no-remote", "-profile", profile, `--remote-debugging-port=${port}`],
    { stdio: "ignore", env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" } },
  );
  // Its first start on a new profile may take more than a minute on a busy machine.
  const opening = until("Firefox", () => connect(`ws://127.0.0.1:${port}/session`), 180_000);
  const call = await opening.catch((error) => {
    child.kill();
    throw error;
  });
  const session = await call("session.new", {
    capabilities: { alwaysMatch: { acceptInsecureCerts: true } },
  });
  await call("webExtension.install", { extensionData: { type: "path", path: extension } });

  // `gesture`, here and below: as if the player had just clicked in that page, for what a browser
  // allows then only. Never in a site's page, where the extension asks for a real click.
  const evaluate = async (context, expression, more = {}) => {
    const answer = await call("script.evaluate", {
      expression,
      target: { context },
      awaitPromise: true,
      ...more,
    });
    if (answer.type === "exception") throw new Error(answer.exceptionDetails.text);
    return answer.result;
  };
  /** In the browser's own window. */
  const inBrowser = async (expression) => {
    const { contexts } = await call("browsingContext.getTree", { "moz:scope": "chrome" });
    await evaluate(contexts[0].context, `void ${expression}`);
  };
  const press = (context, element) =>
    call("input.performActions", {
      context,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          actions: [
            { type: "pointerMove", x: 0, y: 0, origin: { type: "element", element } },
            { type: "pointerDown", button: 0 },
            { type: "pointerUp", button: 0 },
          ],
        },
      ],
    });
  const simplify = (node) => {
    const value = node.value ?? {};
    if (value.nodeType === 3) return [{ text: value.nodeValue }];
    const children = [value.shadowRoot, ...(value.children ?? [])].filter(Boolean);
    const inner = children.flatMap(simplify);
    if (value.nodeType !== 1) return inner;
    return [
      {
        name: value.localName,
        className: value.attributes.class ?? "",
        hidden: "hidden" in value.attributes,
        node: node.sharedId,
        children: inner,
      },
      ...inner,
    ].slice(0, value.localName === "div" ? undefined : 1);
  };
  const tabs = async () =>
    (await call("browsingContext.getTree")).contexts.map(({ context, url }) => ({
      id: context,
      url,
    }));
  return {
    name: `Firefox ${session.capabilities.browserVersion}`,
    downloads,
    popup: `moz-extension://${uuid}/popup.html`,
    tabs,
    open: async (url) => {
      // A test may not navigate to an extension's page: the browser itself opens it.
      if (url.startsWith("moz-extension:")) {
        const before = new Set((await tabs()).map(({ id }) => id));
        await inBrowser(
          `(gBrowser.selectedTab = gBrowser.addTab(${JSON.stringify(url)}, { triggeringPrincipal:
            WebExtensionPolicy.getByID("faceit@untraded.gg").extension.principal }))`,
        );
        const opened = await until(url, async () =>
          (await tabs()).find((tab) => tab.url === url && !before.has(tab.id)),
        );
        return opened.id;
      }
      const { context } = await call("browsingContext.create", { type: "tab" });
      await call("browsingContext.navigate", { context, url, wait: "complete" });
      return context;
    },
    /** Gives the pages one theme and the popup the other, as Firefox's own settings can: "website
     * appearance" for the pages, the toolbar's theme for the popup, a real one here. Returns where
     * the popup is, seen from the extension's tab. */
    opposite: async (site, popup, scheme) => {
      const isDark = scheme === "dark";
      await inBrowser(
        `(Services.prefs.setIntPref("layout.css.prefers-color-scheme.content-override", ${isDark ? 0 : 1}),
          Services.prefs.setIntPref("ui.systemUsesDarkTheme", ${isDark ? 0 : 1}))`,
      );
      await call("browsingContext.activate", { context: site });
      await evaluate(popup, "chrome.action.openPopup()", { userActivation: true });
      const view = "chrome.extension.getViews({ type: 'popup' })[0]";
      await until("the popup", async () => (await evaluate(popup, `!!${view}`)).value);
      return view;
    },
    alike: async (_site, popup) => {
      await evaluate(popup, "chrome.extension.getViews({ type: 'popup' })[0]?.close()");
      for (const name of THEME_PREFS) await inBrowser(`Services.prefs.clearUserPref("${name}")`);
    },
    closeTab: (context) => call("browsingContext.close", { context }),
    evaluate: async (context, expression, gesture = false) => {
      const { value } = await evaluate(
        context,
        `(async () => JSON.stringify(await (${expression})))()`,
        { userActivation: gesture },
      );
      return value === undefined ? undefined : JSON.parse(value);
    },
    click: async (context, selector) => {
      const { nodes } = await call("browsingContext.locateNodes", {
        context,
        locator: { type: "css", value: selector },
      });
      await press(context, { sharedId: nodes[0].sharedId });
    },
    box: async (context) => {
      const html = await evaluate(context, "document.documentElement", {
        serializationOptions: { maxDomDepth: 12, includeShadowTree: "all" },
      });
      return readBox(
        html.value.children.filter((n) => n.value?.localName === "div").flatMap(simplify),
      );
    },
    pressBox: (context, button) => press(context, { sharedId: button.node }),
    screenshot: async (context, file, scheme) => {
      if (scheme === "dark") return; // it has no way to ask for it
      const { data } = await call("browsingContext.captureScreenshot", { context });
      writeFileSync(file, Buffer.from(data, "base64"));
    },
    stopBackground: () => sleep(3500), // it stops by itself, see the preference above
    close: async () => {
      await Promise.race([call("browser.close").catch(() => {}), sleep(3000)]);
      child.kill();
    },
  };
}

export async function chromium(extension, folder, proxyPort) {
  const binary = findBinary("CHROMIUM_BIN", [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/microsoft-edge",
    "/usr/bin/chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ]);
  const profile = join(folder, "profile");
  const downloads = join(folder, "downloads");
  mkdirSync(join(profile, "Default"), { recursive: true });
  mkdirSync(downloads, { recursive: true });
  const preferences = { download: { default_directory: downloads, prompt_for_download: false } };
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify(preferences));
  const port = await freePort();
  const child = spawn(
    binary,
    [
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      `--remote-debugging-port=${port}`,
      `--proxy-server=http://127.0.0.1:${proxyPort}`,
      "--ignore-certificate-errors",
      "--no-first-run",
      `--lang=${process.env.BENCH_LANG ?? "fr"}`,
      "--window-size=1200,800",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const at = `http://127.0.0.1:${port}/json`;
  const version = await until("Chromium", async () => (await fetch(`${at}/version`)).json());
  const call = await connect(version.webSocketDebuggerUrl);
  const targets = async () => (await call("Target.getTargets")).targetInfos;
  // An unpacked extension's id comes from its path. The browser has extensions of its own too.
  const path = Buffer.from(extension, process.platform === "win32" ? "utf16le" : "utf8");
  const hash = createHash("sha256").update(path).digest("hex").slice(0, 32);
  const letters = hash.replace(/./g, (digit) =>
    String.fromCharCode(97 + Number.parseInt(digit, 16)),
  );
  const url = `chrome-extension://${letters}/background.js`;
  const worker = async () =>
    (await targets()).find((target) => target.type === "service_worker" && target.url === url);
  await until("the extension", worker);

  const sessions = new Map();
  const inTab = async (tab, method, params) => {
    if (!sessions.has(tab)) {
      const { sessionId } = await call("Target.attachToTarget", { targetId: tab, flatten: true });
      sessions.set(tab, sessionId);
    }
    return call(method, params, { sessionId: sessions.get(tab) });
  };
  const evaluate = async (tab, expression, gesture = false) => {
    const { result, exceptionDetails } = await inTab(tab, "Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: gesture,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description);
    return result.value;
  };
  const emulate = (tab, scheme) =>
    inTab(tab, "Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
  const press = async (tab, x, y) => {
    await inTab(tab, "Target.activateTarget", { targetId: tab }).catch(() => {});
    for (const type of ["mousePressed", "mouseReleased"]) {
      await inTab(tab, "Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
  };
  const simplify = (node) => {
    if (node.nodeType === 3) return [{ text: node.nodeValue }];
    const inner = [...(node.shadowRoots ?? []), ...(node.children ?? [])].flatMap(simplify);
    if (node.nodeType !== 1) return inner;
    const attributes = node.attributes ?? [];
    const value = (name) => attributes[attributes.indexOf(name) + 1];
    return [
      {
        name: node.localName,
        className: attributes.includes("class") ? value("class") : "",
        hidden: attributes.includes("hidden"),
        node: node.backendNodeId,
        children: inner,
      },
      ...inner,
    ].slice(0, node.localName === "div" ? undefined : 1);
  };
  return {
    name: version.Browser,
    downloads,
    popup: url.replace("background.js", "popup.html"),
    tabs: async () =>
      (await targets())
        .filter(({ type }) => type === "page")
        .map((target) => ({ id: target.targetId, url: target.url })),
    open: async (address) => {
      const { targetId } = await call("Target.createTarget", { url: address });
      await until(address, () =>
        evaluate(targetId, "location.href !== 'about:blank' && document.readyState === 'complete'"),
      );
      return targetId;
    },
    opposite: async (site, popup, scheme) => {
      await emulate(site, scheme);
      await emulate(popup, scheme === "dark" ? "light" : "dark");
      await call("Target.activateTarget", { targetId: site });
      return "window";
    },
    alike: async (site, popup) => {
      for (const tab of [site, popup]) await emulate(tab, "");
    },
    closeTab: (tab) => call("Target.closeTarget", { targetId: tab }),
    evaluate,
    click: async (tab, selector) => {
      const [x, y] = await evaluate(
        tab,
        `(() => { const found = document.querySelector(${JSON.stringify(selector)});
          found.scrollIntoView({ block: "nearest" });
          const r = found.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`,
      );
      await press(tab, x, y);
    },
    box: async (tab) => {
      const { root } = await inTab(tab, "DOM.getDocument", { depth: -1, pierce: true });
      const page = root.children.find((node) => node.localName === "html");
      return readBox(page.children.filter((node) => node.localName === "div").flatMap(simplify));
    },
    pressBox: async (tab, { node }) => {
      const { model } = await inTab(tab, "DOM.getBoxModel", { backendNodeId: node });
      const [x1, y1, , , x3, y3] = model.content;
      await press(tab, (x1 + x3) / 2, (y1 + y3) / 2);
    },
    screenshot: async (tab, file, scheme) => {
      if (scheme) await emulate(tab, scheme);
      // Of the popup, opened in a tab, only what the popup shows.
      const height = await evaluate(
        tab,
        "location.protocol === 'chrome-extension:' && document.body.offsetHeight",
      );
      const clip = height ? { clip: { x: 0, y: 0, width: 340, height, scale: 2 } } : {};
      const { data } = await inTab(tab, "Page.captureScreenshot", clip);
      writeFileSync(file, Buffer.from(data, "base64"));
    },
    stopBackground: async () => {
      const running = await worker();
      if (!running) return;
      await call("Target.closeTarget", { targetId: running.targetId });
      // An event may start it again at once: another target then.
      await until("a stopped worker", async () => (await worker())?.targetId !== running.targetId);
    },
    close: async () => {
      await Promise.race([call("Browser.close").catch(() => {}), sleep(3000)]);
      child.kill();
    },
  };
}
