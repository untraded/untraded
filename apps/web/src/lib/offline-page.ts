// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import en from "../../messages/en.json";
import fr from "../../messages/fr.json";
import { logoHorizontalSvg } from "../components/brand/logo";
import { LOCALE_COOKIE, THEME_COOKIE } from "../i18n/locale";
import { pageTokens } from "./climate-tokens";
import { NEUTRAL } from "./climates";

/**
 * The page the service worker shows when a page cannot load for want of a network
 * (`app/offline/route.ts`). It is kept in the browser's cache, so it holds nothing personal: the
 * same file for every visitor, in both languages, built from the messages. A few lines of script
 * pick the player's language and theme from their cookies (else the browser's), and reload the
 * page once the network is back.
 *
 * Self-contained: the top bar with the logo, a title and its rule, on the site's neutral ground
 * (`climates.ts`). Its type falls back on the system's when the site's fonts are not installed (the
 * font files are not cached).
 */

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function block(lang: "en" | "fr", messages: typeof en) {
  const t = messages.offline;
  return `<div class="l" lang="${lang}" data-l="${lang}">
<div class="panel" role="region" aria-labelledby="h-${lang}">
<div class="head"><h1 id="h-${lang}">${escapeHtml(t.heading)}</h1></div>
<div class="body"><p>${escapeHtml(t.body)}</p>
<button type="button" class="retry">${escapeHtml(t.retry)}</button></div>
</div>
</div>`;
}

const LIGHT = pageTokens(NEUTRAL, "light");
const DARK = pageTokens(NEUTRAL, "dark");
const pair = (name: keyof typeof LIGHT) => `light-dark(${LIGHT[name]},${DARK[name]})`;

const STYLE = `
:root{color-scheme:light dark;
--bg:${pair("background")};--fg:${pair("foreground")};--muted:${pair("muted-foreground")};--border:${pair("border")};
--primary:${pair("primary")};--primary-fg:${pair("primary-foreground")};--ring:${pair("highlight")}}
:root[data-theme=light]{color-scheme:light}
:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;background:var(--bg);color:var(--fg);
font:15px/1.5 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;align-items:center;gap:10px;min-height:calc(52px + env(safe-area-inset-top));padding:env(safe-area-inset-top) 16px 0;
border-bottom:1px solid var(--border)}
header .logo{height:20px;width:auto}
main{max-width:34rem;margin:0 auto;padding:32px 16px}
.head{border-bottom:1px solid var(--border);padding:8px 0}
h1{margin:0;font:600 1.25rem/1.2 Geologica,"IBM Plex Sans",system-ui,sans-serif;letter-spacing:-.025em}
.body{padding:14px 0}
p{margin:0 0 14px;color:var(--muted)}
.retry{font:inherit;font-size:.875rem;font-weight:600;height:44px;padding:0 18px;border:0;
background:var(--primary);color:var(--primary-fg);cursor:pointer;touch-action:manipulation}
.retry:hover{background:var(--fg);color:var(--bg)}
.retry:focus-visible{outline:3px solid var(--ring);outline-offset:2px}
html:not([data-lang=fr]) [data-l=fr],html[data-lang=fr] [data-l=en]{display:none}
`;

// A reload when the network comes back, or on the button, wired first; then the language and the
// theme from the site's cookies (not HttpOnly: the settings write them), else the browser's. The
// cookies are compared with fixed values, never decoded nor inserted into the page.
const SCRIPT = `(function(){
function go(){location.reload()}
window.addEventListener("online",go);
document.querySelectorAll(".retry").forEach(function(b){b.addEventListener("click",go)});
var c={};document.cookie.split(";").forEach(function(p){var i=p.indexOf("=");if(i>0)c[p.slice(0,i).trim()]=p.slice(i+1).trim()});
var l=c[${JSON.stringify(LOCALE_COOKIE)}];
if(l!=="fr"&&l!=="en"){l="en";var w=navigator.languages||[navigator.language||""];for(var j=0;j<w.length;j++){var x=String(w[j]).toLowerCase().split("-")[0];if(x==="fr"||x==="en"){l=x;break}}}
var r=document.documentElement;r.setAttribute("data-lang",l);r.lang=l;document.title=r.getAttribute("data-title-"+l);
var t=c[${JSON.stringify(THEME_COOKIE)}];if(t==="light"||t==="dark")r.setAttribute("data-theme",t);
})();`;

export function offlineHtml(): string {
  return `<!doctype html>
<html lang="en" data-title-en="${escapeHtml(`${en.offline.title} · Untraded`)}" data-title-fr="${escapeHtml(`${fr.offline.title} · Untraded`)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="${LIGHT.background}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${DARK.background}" media="(prefers-color-scheme: dark)">
<title>${escapeHtml(`${en.offline.title} · Untraded`)}</title>
<style>${STYLE}</style>
</head>
<body>
<header>${logoHorizontalSvg("logo")}</header>
<main>
${block("en", en)}
${block("fr", fr)}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

/** A short fingerprint of the page: the service worker names its cache after it, so that a new
 * offline page (new words, new colours) comes with a new worker, which replaces the old copy. */
export function offlineVersion(): string {
  return createHash("sha256").update(offlineHtml()).digest("hex").slice(0, 12);
}
