// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The box on FACEIT's page: what to click, what was sent, what went wrong. It reads nothing from
// the page and touches nothing in it: its own element, closed to the page, is all it adds.

import { ask } from "./messages";
import { type Button, t, type View } from "./view";

const CSS = `
:host { all: initial; }
section { position: fixed; z-index: 2147483647; right: 16px; bottom: 16px; width: 340px;
  max-width: calc(100vw - 32px); box-sizing: border-box; padding: 14px 16px; border-radius: 4px;
  border: 1px solid #3a3f42; border-left: 4px solid #a4a9ab; background: #161819; color: #eee;
  font: 14px/1.45 "IBM Plex Sans", system-ui, sans-serif; box-shadow: 0 6px 24px #000a; }
section[hidden] { display: none; }
.ask { border-left-color: #d9b44a; } .ok { border-left-color: #62cc8b; }
.error { border-left-color: #ff7b6b; }
header { display: flex; justify-content: space-between; gap: 12px; color: #a4a9ab;
  font-size: 12px; }
p { margin: 6px 0 0; } p:empty { display: none; }
.title { font-size: 16px; font-weight: 600; }
.note { color: #a4a9ab; } .error .note { color: #ff9c8f; }
.buttons { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
button { font: inherit; font-size: 13px; padding: 5px 10px; border: 1px solid #757c80;
  border-radius: 4px; background: #2b2f31; color: #eee; cursor: pointer; }
button:hover { background: #3a3f42; }
button:focus-visible { outline: 2px solid #e3c46a; outline-offset: 2px; }
`;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  return made;
}

const host = element("div");
const section = element("section");
section.hidden = true;
section.lang = t("lang");
section.setAttribute("aria-label", "Untraded");
const progress = element("span");
const live = element("div");
live.setAttribute("role", "status");
const lines = { title: element("p", "title"), text: element("p"), note: element("p", "note") };
const buttons = element("div", "buttons");
{
  const style = element("style");
  style.textContent = CSS;
  const name = element("span");
  name.textContent = "Untraded";
  const header = element("header");
  header.append(name, progress);
  live.append(lines.title, lines.text, lines.note);
  section.append(header, live, buttons);
  host.attachShadow({ mode: "closed" }).append(style, section);
}

let shown = "";
let closed = "";

async function press(button: Button): Promise<void> {
  if (button === "close") {
    closed = shown;
    section.hidden = true;
  } else {
    await ask({ type: button });
  }
}

function makeButton(name: Button): HTMLButtonElement {
  const button = element("button");
  button.type = "button";
  button.textContent = t(`button_${name}`);
  button.addEventListener("click", (event) => {
    if (event.isTrusted) void press(name);
  });
  return button;
}

async function update(): Promise<void> {
  const view = await ask<View>({ type: "box", url: location.href });
  const now = JSON.stringify(view);
  // Shown already, unless the page swept it away.
  if (now === shown && (view === null || now === closed || host.isConnected)) return;
  shown = now;
  if (view === null || now === closed) {
    section.hidden = true;
    return;
  }
  if (section.hidden || !host.isConnected) {
    // A screen reader only announces what changes in a box already there.
    for (const line of Object.values(lines)) line.textContent = "";
    document.documentElement.append(host);
    section.hidden = false;
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (now !== shown) return; // something newer came meanwhile
  }
  section.className = view.tone;
  progress.textContent = view.progress;
  // A screen reader announces what changes: only touch what does.
  for (const line of ["title", "text", "note"] as const) {
    if (lines[line].textContent !== view[line]) lines[line].textContent = view[line];
  }
  // Same for the buttons, which may hold the focus.
  const names = view.buttons.join();
  if (buttons.dataset.names !== names) {
    buttons.dataset.names = names;
    buttons.replaceChildren(...view.buttons.map(makeButton));
  }
}

chrome.runtime.onMessage.addListener((message: { type?: string }, _sender, respond) => {
  if (message.type === "ping") respond(location.pathname);
  else if (message.type === "changed") void update();
});
// FACEIT changes page without loading one, and a box has its time: ask again.
let address = location.href;
let asked = Date.now();
setInterval(() => {
  const moved = location.href !== address;
  if (!moved && (section.hidden || Date.now() - asked < 20_000)) return;
  address = location.href;
  asked = Date.now();
  void update();
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void update();
});
void update();
