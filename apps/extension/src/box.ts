// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The box on FACEIT's page: what to click, what was sent, what went wrong. It reads nothing from
// the page and touches nothing in it: its own element, closed to the page, is all it adds.

import css from "./box.css";
import { drawCells } from "./cells";
import { logo } from "./logo";
import { ask, type BoxAnswer } from "./messages";
import ui from "./ui.css";
import { type Button, isPrimary, t, type View } from "./view";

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
section.className = "ui";
section.lang = t("lang");
section.setAttribute("aria-label", "Untraded");
const progress = element("span", "step");
const cells = element("div", "cells");
const live = element("div", "live");
live.setAttribute("role", "status");
const lines = { title: element("h2"), text: element("p"), note: element("p", "note muted") };
const buttons = element("div", "buttons");
{
  const style = element("style");
  style.textContent = ui + css;
  const name = element("span", "logo");
  name.append(logo());
  const bar = element("header", "bar");
  bar.append(name, progress);
  live.append(lines.title, lines.text, lines.note);
  const body = element("div", "body");
  body.append(cells, live, buttons);
  section.append(bar, body);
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

function makeButton(name: Button, view: View): HTMLButtonElement {
  let look = "";
  if (isPrimary(view, name)) look = "primary";
  else if (name === "skip") look = "quiet";
  const button = element("button", look);
  button.type = "button";
  button.textContent = t(`button_${name}`);
  button.addEventListener("click", (event) => {
    if (event.isTrusted) void press(name);
  });
  return button;
}

async function update(opened = false): Promise<void> {
  const answer = await ask<BoxAnswer>({ type: "box", url: location.href, opened });
  if (answer?.theme) section.dataset.theme = answer.theme;
  else delete section.dataset.theme;
  const view = answer?.view ?? null;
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
  section.className = `ui ${view.tone}`;
  progress.textContent = view.progress;
  drawCells(cells, view.done, view.total);
  // A screen reader announces what changes: only touch what does.
  for (const line of ["title", "text", "note"] as const) {
    if (lines[line].textContent !== view[line]) lines[line].textContent = view[line];
  }
  // Same for the buttons, which may hold the focus.
  const names = `${view.tone} ${view.buttons.join()}`;
  if (buttons.dataset.names !== names) {
    buttons.dataset.names = names;
    buttons.replaceChildren(...view.buttons.map((name) => makeButton(name, view)));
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
  void update(moved);
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void update(true);
});
void update(true);
