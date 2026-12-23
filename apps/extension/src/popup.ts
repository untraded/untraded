// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The popup: one screen at a time, with one thing to do on it. The settings are behind the gear.

import { instanceOrigin, instancePattern, isPlainHttp, isToken, type Matches } from "./api";
import { drawCells } from "./cells";
import { logo } from "./logo";
import { ask, type Failure, type PopupRequest } from "./messages";
import { BATCH } from "./state";
import {
  isPrimary,
  leftText,
  PAGES,
  type Page,
  type PopupState,
  plural,
  type ReadyAction,
  readyView,
  reasonText,
  t,
} from "./view";

const SCREENS = ["access", "left", "unlinked", "offer", "ready", "run", "end", "settings"] as const;
type Screen = (typeof SCREENS)[number];

function get<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(id);
  return found as T;
}
const address = get<HTMLInputElement>("address");
const token = get<HTMLInputElement>("token");
const always = get<HTMLInputElement>("always");
const gear = get("gear");

let state: PopupState | null = null;
/** The list of matches, or why there is none. Null while it loads. */
let matches: Matches | string | null = null;
let settings = false;
let screen: Screen | null = null;

function setText(id: string, text: string): void {
  const found = get(id);
  if (found.textContent !== text) found.textContent = text;
}

const isFailure = (result: unknown): result is Failure =>
  typeof result === "object" && result !== null && "error" in result;

/** Sends a request, and shows the refusal if there is one. Tells whether it went well. */
async function send(request: PopupRequest): Promise<boolean> {
  const result = await ask(request);
  if (isFailure(result)) setText("alert", reasonText(result.error));
  return !isFailure(result);
}

const openSite = (page: Page, instance = state?.instance) =>
  chrome.tabs.create({ url: `${instance}${PAGES[page]}` });
const toImport = (): number =>
  matches === null || typeof matches === "string" ? 0 : matches.items.length;

let starting = false;
async function start(count: number): Promise<void> {
  if (starting) return;
  starting = true;
  await send({ type: "start", count });
  await load(); // it may have started nothing: the list had changed
  starting = false;
}

const ACTIONS: Record<ReadyAction, () => unknown> = {
  recent: () => start(BATCH),
  all: () => start(toImport()),
  retry: () => loadMatches(),
  open: () => openSite("open"),
  consent: () => openSite("consent"),
  settings: () => openSite("settings"),
  upload: () => openSite("upload"),
};

function actionLabel(action: ReadyAction, alone: boolean, count: number): string {
  if (action === "recent") return t("import_recent", BATCH);
  if (action === "all") return alone ? plural("import_all", count) : t("all_button");
  if (action === "retry") return t("retry_button");
  return t(`button_${action}`);
}

function drawReady(): void {
  const view = matches === null ? null : readyView(matches);
  const count = view?.count ?? null;
  get("ready-count").hidden = count === null;
  setText("ready-count", String(count ?? ""));
  setText("ready-title", view?.title ?? t("loading"));
  setText("ready-text", view?.text ?? "");
  setText("ready-note", state?.failures ?? "");
  const actions = view?.actions ?? [];
  const row = get("ready-actions");
  const key = `${count} ${actions.join()}`;
  if (row.dataset.key === key) return;
  row.dataset.key = key;
  const focused = row.contains(document.activeElement);
  row.replaceChildren(
    ...actions.map((action, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.id = `do-${action}`;
      if (index === 0) button.className = "primary";
      button.textContent = actionLabel(action, actions.length === 1, count ?? 0);
      if (action === "all" && index > 0) button.ariaLabel = t("all_label", count ?? 0);
      listen(button, ACTIONS[action]);
      return button;
    }),
  );
  if (focused) get("ready").querySelector("h2")?.focus();
}

function drawRun(): void {
  const view = state?.run;
  if (!view) return;
  setText("run-progress", view.progress);
  drawCells(get("run-cells"), view.done, view.total);
  get("run-body").className = `body ${view.tone}`;
  setText("run-title", view.title);
  setText("run-text", view.text);
  setText("run-note", view.note);
  const focused = document.activeElement;
  for (const name of ["resume", "stop", "skip"] as const) {
    const button = get(name);
    button.hidden = !view.buttons.includes(name);
    button.classList.toggle("primary", isPrimary(view, name));
    // A button that goes away leaves the focus to the title.
    if (button.hidden && button === focused) get("run-title").focus();
  }
}

function drawEnd(): void {
  const end = state?.end;
  if (!end) return;
  setText("end-title", end.title);
  setText("end-count", String(end.count));
  setText("end-label", end.label);
  setText("end-text", end.text);
  setText("end-note", end.note);
  setText("end-open", t(`button_${end.page}`));
  const ready = matches === null ? null : readyView(matches);
  setText("end-left", leftText(end, matches));
  // Not when the instance would refuse them. Without the list, the next screen says why.
  get("end-more").hidden = !ready?.actions.some((action) => action === "all" || action === "retry");
}

function drawSettings({ linked, instance, always: on }: PopupState): void {
  setText("linked", linked ? t("linked_to", new URL(instance).host) : t("not_linked"));
  get("always-row").hidden = !linked;
  get("always-help").hidden = !linked;
  get("unlink").hidden = !linked;
  always.checked = on;
  // What the player types stays, unless the instance changed under it.
  if (address.dataset.instance !== instance) {
    address.dataset.instance = instance;
    address.value = instance;
  }
}

/** What the screen says, for a screen reader. */
function words(): string {
  if (screen === "run" && state?.run) {
    const { progress, title, text, note } = state.run;
    return `${progress}. ${title}. ${text} ${note}`;
  }
  if (screen === "end" && state?.end) {
    const { title, count, label, text, note } = state.end;
    return `${title}. ${count} ${label}. ${text} ${note} ${get("end-left").textContent}`;
  }
  if (screen === "settings" || screen === null) return "";
  const title = get(screen).querySelector("h2")?.textContent?.trim() ?? "";
  if (screen === "ready") return `${title}. ${get("ready-text").textContent}`;
  if (screen !== "left" && screen !== "offer") return title;
  const lines = [...get(screen).querySelectorAll("p")].map((line) => line.textContent);
  return `${title} ${lines.join(" ")}`;
}

function wanted({ missing, run, end, linked, offer, left }: PopupState): Screen {
  if (settings) return "settings";
  if (missing.length > 0) return "access";
  if (run) return "run";
  if (left !== null) return "left";
  if (!linked) return "unlinked";
  if (offer) return "offer";
  return end ? "end" : "ready";
}

function draw(): void {
  if (!state) return;
  const before = screen;
  const focused = before !== null && get(before).contains(document.activeElement);
  screen = wanted(state);
  drawReady();
  drawRun();
  drawEnd();
  drawSettings(state);
  setText("left-text", state.left ? t("left_text", new URL(state.left).host) : "");
  get("access-stop").hidden = state.run === null;
  get("missing").replaceChildren(
    ...state.missing.map((origin) => {
      const item = document.createElement("li");
      item.textContent = origin.replace("/*", "");
      return item;
    }),
  );
  for (const name of SCREENS) get(name).hidden = name !== screen;
  gear.ariaExpanded = String(settings);
  // The keyboard follows; otherwise, the change is only told.
  if (before !== screen && focused) get(screen).querySelector("h2")?.focus();
  else setText("said", words());
}

async function loadState(): Promise<void> {
  state = (await ask<PopupState>({ type: "state" })) ?? state;
  draw();
}

let asked = 0;
async function loadMatches(): Promise<void> {
  asked += 1;
  const mine = asked;
  matches = null;
  draw();
  if (!state?.linked || state.run || state.missing.length > 0) return;
  const result = await ask<Matches | Failure>({ type: "matches" });
  if (mine !== asked) return; // asked again meanwhile
  matches = isFailure(result) ? result.error : (result ?? "unknown");
  draw();
}

async function load(): Promise<void> {
  await loadState();
  await loadMatches();
}

function showSettings(shown: boolean): void {
  if (settings === shown) return;
  settings = shown;
  draw();
  get(shown ? "back" : "gear").focus();
}

/** Called right in a click: a browser only asks the player then. The question may close the
 * popup, so nothing here waits for the answer: the background script hears it too. */
function requestAccess(origins: string[]): void {
  chrome.permissions
    .request({ origins })
    .catch(() => false)
    .then((granted) => {
      if (!granted) setText("alert", t("access_refused"));
      return load();
    });
}

function listen(element: HTMLElement, action: () => unknown): void {
  element.addEventListener("click", () => {
    setText("alert", "");
    void action();
  });
}
const on = (id: string, action: () => unknown) => listen(get(id), action);

on("gear", () => showSettings(!settings));
on("back", () => showSettings(false));
on("allow", () => requestAccess(state?.missing ?? []));
on("access-stop", () => send({ type: "stop" }));
on("site-settings", () => openSite("settings"));
on("left-settings", async () => {
  const from = state?.left ?? undefined;
  await send({ type: "read" }); // opening a tab closes the popup
  await openSite("settings", from);
});
on("left-close", () => send({ type: "read" }));
on("offer-yes", () => send({ type: "always", on: true }));
on("offer-no", () => send({ type: "always", on: false }));
on("resume", () => send({ type: "resume" }));
on("skip", () => send({ type: "skip" }));
on("stop", () => send({ type: "stop" }));
on("end-open", () => openSite(state?.end?.page ?? "open"));
on("end-more", () => send({ type: "dismiss" }));
on("unlink", async () => {
  if (!(await send({ type: "unlink" }))) return;
  await loadState();
  showSettings(false);
  if (screen) get(screen).querySelector("h2")?.focus(); // what to do next, not the gear
});
always.addEventListener("change", () => send({ type: "always", on: always.checked }));

address.addEventListener("input", () => {
  const origin = instanceOrigin(address.value);
  setText("plain", origin && isPlainHttp(origin) ? t("plain_http") : "");
});
get("form").addEventListener("submit", (event) => {
  event.preventDefault();
  setText("alert", "");
  const instance = instanceOrigin(address.value);
  const typed = token.value.trim();
  // Without a code, saving the address already linked would only unlink it.
  const pointless = !typed && state?.linked && instance === state.instance;
  if (!instance) {
    setText("alert", t("bad_address"));
    address.focus();
  } else if (pointless || (typed && !isToken(typed))) {
    setText("alert", t("bad_token"));
    token.focus();
  } else {
    // Saved whatever the answer: the browser's question may close this popup.
    send({ type: "link", instance, token: typed || null }).then((done) => {
      if (done) showSettings(false);
    });
    token.value = "";
    const faceit = (state?.missing ?? []).filter((origin) => origin === "https://www.faceit.com/*");
    requestAccess([instancePattern(instance), ...faceit]);
  }
});

document.documentElement.lang = t("lang");
gear.ariaLabel = t("settings");
gear.title = t("settings");
get("logo").append(logo());
for (const found of document.querySelectorAll<HTMLElement>("[data-t]")) {
  found.textContent = t(found.dataset.t ?? "");
}
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  await loadState();
  // The list only changes with the link, or with a run that starts or ends.
  if ("token" in changes || "instance" in changes || "ended" in changes) await loadMatches();
});
void load();
