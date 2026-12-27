<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# FACEIT extension

A browser extension for Firefox and Chrome (and Edge, Brave...) that imports a player's FACEIT matches into Untraded, one click per match, with no file to keep and no form to fill in.

1. The player links the extension to their Untraded account, once.
2. The extension shows how many FACEIT matches are left to import. "Import the 10 most recent" (or "All") opens the first one, and the icon counts them: 2/10. The 10 most recent come first, in the order they were played: a report compares a match with those before it, so the first import must bring matches that follow one another. The others come next, from the oldest, the first to go; those the player skipped come last. On the site, "Import my matches" above the list of FACEIT matches does the same as "Import the 10 most recent", or shows the tab of the import already going on.
3. **The player clicks "Watch demo"** and passes FACEIT's check if there is one. A download starts.
4. The extension hands the download's link to Untraded, which fetches the demo. Once Untraded has accepted it, the extension cancels the download. If Untraded refuses it or does not answer, the download goes on as if the extension were not there, and the extension says why.
5. The next match opens in a new tab, and the previous one closes. A best-of-three stays on its tab until its last map is sent: once one map is there, the instance names those missing (`maps_left`), and the box and the popup say which one to click. Each map is asked for once at most in an import; when FACEIT does not list the maps, the match is done with its first one. The counts are of matches, not of maps.

Only a demo that comes from FACEIT's pages is sent. When the browser does not say where a download comes from, the extension sends it only from a demo host it knows (`src/faceit.ts`, the server's list), and only for the match it is asking for or, with "Always send", one the instance waits for (not over `http://`); otherwise it says so and leaves the download alone. A host it does not know, reached from FACEIT, is the instance's to accept or refuse.

Outside an import, downloads are left alone, unless the player turns on "Always send". The popup offers it once, right after each link, with what it does; nothing is chosen for the player. With it, the page of a match that waits says that a click on "Watch demo" is enough: the page's address tells which match it is. Without it, the box says nothing there, since a click would only download the demo.

The rest of the time, the icon counts the matches that wait. The extension asks the instance for the list every 30 minutes, when the browser starts, after a link or an update, when the popup opens, and when the player comes to a match's page with "Always send" on, if the list is more than 5 minutes old. An import asks for it between two matches, and has the icon to itself. On an instance reached without encryption (`http://`, other than this computer), only the popup and an import ask, for the list and for what became of a demo sent: elsewhere than at home, the token would go in clear, again and again, to whatever has that address. A demo sent with "Always send" still takes the token along, at the player's click: there, prefer `https://`, or leave it off. The count goes when the instance would refuse them (the day's limit, no consent...).

At the end, "Open Untraded" leads to the reports (`/sessions`), a missing consent to where it is given (`/welcome`), and a link no longer valid to the extension's settings (`/settings#extension`), always on the linked instance.

## What it never does

- It never clicks "Watch demo", nor anything else on FACEIT.
- It never shows, triggers or solves a captcha.
- It never calls a FACEIT API, and never reads FACEIT's cookies, tokens or page content.
- It changes nothing on FACEIT's pages: it only adds its own status box, isolated from the page. FACEIT's scripts could see that a box is there, not what it says.
- It never sends anything anywhere but to the linked Untraded instance.

Keep it so: a change that breaks one of these is refused, even when the automation looks easy.

## Permissions

| Permission | Why |
|---|---|
| `downloads` | See that the player started a FACEIT demo's download, and cancel it once Untraded has the demo. Any other download is ignored |
| `storage` | Remember the link with Untraded, its theme, "Always send", where an import stands, which matches wait and which come last, the demos sent until Untraded has them, and the site left until the player has read what remains to do there: the browser may stop the extension at any time |
| `alarms` | Look again every half-minute while Untraded is busy or fetching a demo, end an import left for an hour, and count the matches that wait every 30 minutes |
| `scripting` | Put the script of the "Link" and "Import my matches" buttons on the instance's pages: those of a **self-hosted** one, once the player has allowed its address, and those already open when the extension is installed. Nothing else is injected, and nothing on FACEIT |
| `https://app.untraded.gg/*` | Talk to the public instance, take the link from its settings page, and see whether the site shows light or dark |
| `https://www.faceit.com/*` (content script) | Show the status box |
| `https://*/*`, `http://*/*` (**optional**) | None is granted at installation. A self-hosted instance may be at any address: the player types it, and the browser asks for that host alone. It is given back when the player unlinks |

Firefox lets the player refuse or take back the two addresses: the popup then says what is missing, and asks for it again.

## The link with Untraded

The token (`utx_...`) is shown once by Untraded's settings, opens only the few routes the extension needs, and can be revoked there. It stays in the browser's extension storage, and goes only to the linked instance, never through a redirect.

Unlinking in the popup erases the token from the browser, but no route lets the token revoke itself: the site goes on showing the extension as linked. The popup says so until the player has read it, and opens the settings of the instance left, where the link ends for good.

An instance is a whole origin, such as `http://localhost:3000`: a path typed after it is dropped, and its API is at `/api`.

On the instance's own pages (`src/link.ts`), with `window.postMessage` and the page's own origin:

| The site says | The extension answers |
|---|---|
| `{ type: "untraded:hello" }` | `{ type: "untraded:extension", version, can }`; `can` lists what else the page may ask: `["start"]`. Up to 0.3.0, there is no `can` |
| `{ type: "untraded:link", token }` | `{ type: "untraded:linked" }`, once saved. Right after a click only, like the next one |
| `{ type: "untraded:start", link }` | `{ type: "untraded:started", ok, reason }`: `ok` when an import is running, its tab in front; or else `reason`, a code, and nothing opens |

`link` is the mark of the link of the account signed in on the page (`link_mark` of `GET /extension`): the first 16 hex characters of SHA-256 of `untraded-link:` and the token's SHA-256 in hex. The extension computes the one of its own token (`src/mark.ts`). Unless they are the same, nothing is opened, shown or asked, not even for an import going on, and the answer is `other_link`: an import never leaves for another account than the page's. The extension's mark is never told.

`untraded:start` holds nothing else, and nothing else in it is read. It counts only:

- from the page itself, on the very origin of the linked instance: any other page, a frame, or a page of an instance unlinked since gets no answer (the public site, where a new player links from, hears `other_link`). Checked again when its turn comes;
- right after a click or a key pressed in that page (`navigator.userActivation`, about 5 s), as for a pop-up: a script alone opens nothing. A browser that cannot tell (none of those supported) links as before, and starts nothing;
- once every 5 s at most when a tab has to open (`too_soon`), linking again included. The import's tab, loaded or on its way, is shown rather than opened again.

The page never hears of the token, the matches or FACEIT's tabs. The reasons are the API's (`off`, `consent`, `quota`, `disk_full`), `nothing`, `faceit_off`, `faceit_not_found`, `faceit_unavailable`, `other_link`, `too_soon`, `unauthorized`, `unreachable`, `no_access`, `private` (a private window) and `unknown`. **Starting is all it does**: the player clicks "Watch demo" themselves on each page.

For a self-hosted instance, open the extension's settings (the gear), then "Link by hand, or another site": type the address and, unless you press "Link" on the site afterwards, the link code (the token). Over `http://`, the token can be read on the network: prefer `https://`.

## Its look

The popup and the box share the colours of `src/ui.css`, their own: the site's follow the map. Light or dark is what the linked instance's site last showed: on its pages, the script above reads `data-theme` on `<html>`, `light` or `dark`, or else what the browser gives the page, and nothing more. The browser decides only until then: it may give the popup another theme than the pages (Firefox's popup follows the toolbar). The theme is forgotten when the player unlinks.

The popup's font is IBM Plex Sans, packed from `@fontsource/ibm-plex-sans` with its licence (SIL Open Font License). The box uses it only if the player has it: no file of the extension is open to web pages.

## Develop

```bash
pnpm --filter @untraded/extension build      # dist/firefox, dist/chrome and a zip of each
pnpm --filter @untraded/extension test
pnpm --filter @untraded/extension bench      # the real build in Firefox and Edge, see below
```

`src/background.ts` listens to the browser; `src/run.ts` is the import itself; `src/waiting.ts` is the list of the matches that wait; `src/box.ts` is the box on FACEIT; `src/popup.*` is the popup; `src/view.ts` puts the state into words for both, and `src/ui.css` gives them their look. Every text is in `public/_locales`. Everything uses the `chrome.*` API, which Firefox has too: only the manifest differs (`manifest.mjs`, whose permissions a test compares with 0.3.0's).

Load it unpacked:

- **Firefox** (140 or later): `about:debugging#/runtime/this-firefox`, "Load Temporary Add-on...", and pick `dist/firefox/manifest.json`. Firefox forgets it when it closes.
- **Chrome, Edge** (120 or later): `chrome://extensions`, turn on "Developer mode", "Load unpacked", and pick `dist/chrome`.

### The bench

`pnpm bench` (or `pnpm bench firefox`, `pnpm bench chrome`) drives a throwaway Firefox and a throwaway Edge, headless, through whole imports: several matches, a captcha, tabs closed half-way, refusals, a busy instance, one that goes down, the background script stopped half-way, a match opened outside an import, a permission taken back, an unlink, a start from the site, a best-of-three, a self-hosted instance, the data of an earlier version, the site's theme. A local proxy answers for FACEIT and Untraded under their real names and refuses every other host, so it tests the very files the stores get and never reaches the real sites. It needs `openssl`; `FIREFOX_BIN` and `CHROMIUM_BIN` say where the browsers are when it does not find them. It leaves screenshots of every screen in a temporary folder, whose path it prints; `BENCH_LANG=en` takes Edge's in English.

Never try it on FACEIT with an account that is not yours.

### Limits

- A best-of-three goes on to its other maps only when FACEIT lists them, which the instance learns once the first one is there. If the instance does not answer just then, the import goes on with the next match, and the other maps wait for the next import.
- With "Always send", outside an import, the box says nothing of the maps left.
- In Firefox set to "Always ask where to save files", the file dialog comes first: the demo is sent after it.
- Once Untraded has accepted the link, the download is cancelled: if Untraded then fails to fetch the demo, the extension says so, and the match is to be imported again.
- On an instance without encryption, such a failure is said only once the popup is open, or during an import.
- When the browser does not say where a download comes from, "Always send" needs the instance's list: a second map just after the first waits for the next list, a match older than the list is not in it, and without `FACEIT_API_KEY` on the instance there is none. An instance without encryption is then sent nothing outside an import.
- Outside an import, what is said of a demo not sent shows in the box, on FACEIT's pages, for a minute: with none open, the only sign is the download that goes on.
- A download already complete when Untraded accepts the demo stays on the disk.
- In a private window, downloads are left alone, and the box on a match's page says so when the player would expect otherwise (an import, or "Always send"). A browser runs no extension there unless the player allows it: then nothing can be shown.
- With "Always send", the demo of a match the player did not play is sent too, if the browser says that it comes from FACEIT: Untraded refuses it once it has read it, and the browser's own download is already cancelled.
- The site's "Last used" date moves when the extension asks for the list, not only when it sends a demo.

## Publish

Bump `version` in `package.json`, then `pnpm --filter @untraded/extension build`. The listing's texts, the permission justifications and the privacy statement are in [STORE.md](STORE.md). The icons and `src/logo.ts` are the Untraded logo: a fork must use its own name and logo ([TRADEMARKS.md](../../TRADEMARKS.md)).

- **Firefox**: [addons.mozilla.org/developers](https://addons.mozilla.org/developers/), "Submit a New Add-on", `dist/untraded-firefox-<version>.zip`. The code is bundled, so Mozilla asks for the source: `git archive --format=zip -o source.zip HEAD`, with "Node 26, `npm install -g pnpm@12`, `pnpm install --frozen-lockfile`, `pnpm --filter @untraded/extension build`" as build instructions. "On your own" instead of "On this site" gives a signed file to install by hand, without a public listing.
- **Chrome**: [chrome.google.com/webstore/devconsole](https://chrome.google.com/webstore/devconsole), "New item", `dist/untraded-chrome-<version>.zip`. "Unlisted" keeps it to those who have the link.

Once published, set the two pages' addresses in the instance (`UNTRADED_EXTENSION_FIREFOX_URL`, `UNTRADED_EXTENSION_CHROME_URL`).
