<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# FACEIT extension

A browser extension for Firefox and Chrome (and Edge, Brave...) that imports a player's FACEIT matches into Untraded, one click per match, with no file to keep and no form to fill in.

1. The player links the extension to their Untraded account, once.
2. The extension shows how many FACEIT matches are left to import. "Import the 5 oldest" (or "All") opens the first one, and the icon counts them: 2/5. The oldest come first, since they are the first to go; those the player skipped come last.
3. **The player clicks "Watch demo"** and passes FACEIT's check if there is one. A download starts.
4. The extension hands the download's link to Untraded, which fetches the demo. Once Untraded has accepted it, the extension cancels the download. If Untraded refuses it or does not answer, the download goes on as if the extension were not there, and the extension says why.
5. The next match opens in a new tab, and the previous one closes.

Outside an import, downloads are left alone, unless the player ticks "Always send".

## What it never does

- It never clicks "Watch demo", nor anything else on FACEIT.
- It never shows, triggers or solves a captcha.
- It never calls a FACEIT API, and never reads FACEIT's cookies, tokens or page content.
- It changes nothing on FACEIT's pages: it only adds its own status box, isolated from the page.
- It never sends anything anywhere but to the linked Untraded instance.

Keep it so: a change that breaks one of these is refused, even when the automation looks easy.

## Permissions

| Permission | Why |
|---|---|
| `downloads` | See that the player started a FACEIT demo's download, and cancel it once Untraded has the demo. Any other download is ignored |
| `storage` | Remember the link with Untraded, its theme, where an import stands and which matches come last: the browser may stop the extension at any time |
| `alarms` | Look again every half-minute while Untraded is busy or fetching a demo, and end an import left for an hour |
| `scripting` | Put the script of the "Link" button on the instance's pages: those of a **self-hosted** one, once the player has allowed its address, and those already open when the extension is installed. Nothing else is injected, and nothing on FACEIT |
| `https://app.untraded.gg/*` | Talk to the public instance, take the link from its settings page, and see whether the site shows light or dark |
| `https://www.faceit.com/*` (content script) | Show the status box |
| `https://*/*`, `http://*/*` (**optional**) | None is granted at installation. A self-hosted instance may be at any address: the player types it, and the browser asks for that host alone. It is given back when the player unlinks |

Firefox lets the player refuse or take back the two addresses: the popup then says what is missing, and asks for it again.

## The link with Untraded

The token (`utx_...`) is shown once by Untraded's settings, opens only the few routes the extension needs, and can be revoked there. It stays in the browser's extension storage, and goes only to the linked instance, never through a redirect.

On the instance's own pages (`src/link.ts`), with `window.postMessage` and the page's own origin:

| The site says | The extension answers |
|---|---|
| `{ type: "untraded:hello" }` | `{ type: "untraded:extension", version }` |
| `{ type: "untraded:link", token }` | `{ type: "untraded:linked" }`, once saved |

For a self-hosted instance, open the extension's settings (the gear), then "Link by hand, or another site": type the address and, unless you press "Link" on the site afterwards, the link code (the token). Over `http://`, the token can be read on the network: prefer `https://`.

## Its look

The popup and the box look like the site: `src/ui.css` has the site's colours, and a test keeps them so. Light or dark is what the linked instance's site last showed: on its pages, the script above reads `data-theme` on `<html>`, `light` or `dark`, or else what the browser gives the page, and nothing more. The browser decides only until then: it may give the popup another theme than the pages (Firefox's popup follows the toolbar). The theme is forgotten when the player unlinks.

The popup's font is IBM Plex Sans, packed from `@fontsource/ibm-plex-sans` with its licence (SIL Open Font License). The box uses it only if the player has it: no file of the extension is open to web pages.

## Develop

```bash
pnpm --filter @untraded/extension build      # dist/firefox, dist/chrome and a zip of each
pnpm --filter @untraded/extension test
pnpm --filter @untraded/extension bench      # the real build in Firefox and Edge, see below
```

`src/background.ts` listens to the browser; `src/run.ts` is the import itself; `src/box.ts` is the box on FACEIT; `src/popup.*` is the popup; `src/view.ts` puts the state into words for both, and `src/ui.css` gives them their look. Every text is in `public/_locales`. Everything uses the `chrome.*` API, which Firefox has too: only the manifest differs (`build.mjs`).

Load it unpacked:

- **Firefox** (140 or later): `about:debugging#/runtime/this-firefox`, "Load Temporary Add-on...", and pick `dist/firefox/manifest.json`. Firefox forgets it when it closes.
- **Chrome, Edge** (120 or later): `chrome://extensions`, turn on "Developer mode", "Load unpacked", and pick `dist/chrome`.

### The bench

`pnpm bench` (or `pnpm bench firefox`, `pnpm bench chrome`) drives a throwaway Firefox and a throwaway Edge, headless, through whole imports: several matches, a captcha, tabs closed half-way, refusals, a busy instance, one that goes down, the background script stopped half-way, a permission taken back, a self-hosted instance, the data of an earlier version, the site's theme. A local proxy answers for FACEIT and Untraded under their real names and refuses every other host, so it tests the very files the stores get and never reaches the real sites. It needs `openssl`; `FIREFOX_BIN` and `CHROMIUM_BIN` say where the browsers are when it does not find them. It leaves screenshots of every screen in a temporary folder, whose path it prints; `BENCH_LANG=en` takes Edge's in English.

Never try it on FACEIT with an account that is not yours.

### Limits

- A best-of-3 has one demo per map: only the one the player downloads first is sent.
- In Firefox set to "Always ask where to save files", the file dialog comes first: the demo is sent after it.
- Once Untraded has accepted the link, the download is cancelled: if Untraded then fails to fetch the demo, the extension says so, and the match is to be imported again.
- A download already complete when Untraded accepts the demo stays on the disk.
- In a private window, downloads are left alone.

## Publish

Bump `version` in `package.json`, then `pnpm --filter @untraded/extension build`. The listing's texts, the permission justifications and the privacy statement are in [STORE.md](STORE.md). The icons and `src/logo.ts` are the Untraded logo: a fork must use its own name and logo ([TRADEMARKS.md](../../TRADEMARKS.md)).

- **Firefox**: [addons.mozilla.org/developers](https://addons.mozilla.org/developers/), "Submit a New Add-on", `dist/untraded-firefox-<version>.zip`. The code is bundled, so Mozilla asks for the source: `git archive --format=zip -o source.zip HEAD`, with "Node 24, `corepack enable`, `pnpm install --frozen-lockfile`, `pnpm --filter @untraded/extension build`" as build instructions. "On your own" instead of "On this site" gives a signed file to install by hand, without a public listing.
- **Chrome**: [chrome.google.com/webstore/devconsole](https://chrome.google.com/webstore/devconsole), "New item", `dist/untraded-chrome-<version>.zip`. "Unlisted" keeps it to those who have the link.

Once published, set the two pages' addresses in the instance (`UNTRADED_EXTENSION_FIREFOX_URL`, `UNTRADED_EXTENSION_CHROME_URL`).
