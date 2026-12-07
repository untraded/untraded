// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { instanceOrigin, instancePattern, isPlainHttp, isToken, type Matches } from "./api";
import { ask, type Failure, type PopupRequest } from "./messages";
import type { Local } from "./state";
import { plural, reasonText, t, type View } from "./view";

type State = Omit<Local, "link" | "token"> & {
  linked: boolean;
  missing: string[];
  view: View | null;
};

function get<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(id);
  return found as T;
}
const address = get<HTMLInputElement>("address");
const token = get<HTMLInputElement>("token");
const always = get<HTMLInputElement>("always");
const start = get<HTMLButtonElement>("import");

let state: State | null = null;

function setText(id: string, text: string): void {
  const found = get(id);
  if (found.textContent !== text) found.textContent = text;
}

function row(...texts: string[]): HTMLLIElement {
  const item = document.createElement("li");
  for (const text of texts.filter(Boolean)) {
    const span = document.createElement("span");
    span.textContent = text;
    item.append(span);
  }
  return item;
}

function mapName(map: string | null): string {
  const name = map?.replace(/^(de|cs)_/, "") ?? "";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function day(text: string | null): string {
  const date = new Date(text ?? "");
  if (Number.isNaN(date.getTime())) return "";
  const format = { dateStyle: "medium", timeStyle: "short" } as const;
  return new Intl.DateTimeFormat(chrome.i18n.getUILanguage(), format).format(date);
}

/** Sends a request, and shows the refusal if there is one. */
async function send<T>(request: PopupRequest): Promise<T | null> {
  const result = await ask<T | Failure>(request);
  if (typeof result === "object" && result !== null && "error" in result) {
    setText("alert", reasonText(result.error));
    return null;
  }
  return result;
}

async function showState(): Promise<void> {
  state = await ask<State>({ type: "state" });
  if (!state) return;
  const { run, view, linked, missing } = state;
  setText("instance", new URL(state.instance).host);
  get("access").hidden = missing.length === 0;
  get("missing").replaceChildren(...missing.map((origin) => row(origin.replace("/*", ""))));
  get("unlinked").hidden = linked;
  get("manual").hidden = linked;
  get("options").hidden = !linked;
  always.checked = state.always;
  if (document.activeElement !== address && !address.value) address.value = state.instance;
  get("run").hidden = view === null;
  get("run-buttons").hidden = run === null;
  setText("run-progress", view?.progress ?? "");
  setText("run-title", view?.title ?? "");
  setText("run-text", view?.text ?? "");
  setText("run-note", view?.note ?? "");
  get<HTMLButtonElement>("skip").disabled = run?.phase === "sending";
  if (run || !linked) get("matches").hidden = true;
}

async function showMatches(): Promise<void> {
  if (!state?.linked || state.run || state.missing.length > 0) return;
  get("matches").hidden = false;
  start.hidden = true;
  setText("count", t("loading"));
  const matches = await send<Matches>({ type: "matches" });
  if (!matches) {
    get("matches").hidden = true;
    return;
  }
  const { items, refusal, faceit } = matches;
  const blocked = refusal !== null && refusal !== "busy";
  setText("count", items.length ? plural("to_import", items.length) : t("none_to_import"));
  setText("matches-text", refusal ? reasonText(refusal) : t(`faceit_${faceit}`));
  get("list").replaceChildren(...items.map((item) => row(day(item.finished), mapName(item.map))));
  start.hidden = items.length === 0 || blocked;
}

async function show(): Promise<void> {
  await showState();
  await showMatches();
}

/** Called right in a click: a browser only asks the player then. The question may close the
 * popup, so nothing here waits for the answer: the background script hears it too. */
function requestAccess(origins: string[]): void {
  chrome.permissions
    .request({ origins })
    .catch(() => false)
    .then((granted) => {
      if (!granted) setText("alert", t("access_refused"));
      return show();
    });
}

function on(id: string, action: () => unknown): void {
  get(id).addEventListener("click", () => {
    setText("alert", "");
    void action();
  });
}

on("allow", () => requestAccess(state?.missing ?? []));
on("settings", () => chrome.tabs.create({ url: `${state?.instance}/settings` }));
on("import", async () => {
  start.disabled = true;
  await send({ type: "start" });
  start.disabled = false;
});
on("resume", () => send({ type: "resume" }));
on("skip", () => send({ type: "skip" }));
on("stop", () => send({ type: "stop" }));
on("unlink", () => send({ type: "unlink" }));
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
  if (!instance) {
    setText("alert", t("bad_address"));
    address.focus();
  } else if (typed && !isToken(typed)) {
    setText("alert", t("bad_token"));
    token.focus();
  } else {
    // Saved whatever the answer: the browser's question may close this popup.
    void send({ type: "link", instance, token: typed || null });
    token.value = "";
    const faceit = (state?.missing ?? []).filter((origin) => origin === "https://www.faceit.com/*");
    requestAccess([instancePattern(instance), ...faceit]);
  }
});

document.documentElement.lang = t("lang");
for (const found of document.querySelectorAll<HTMLElement>("[data-t]")) {
  found.textContent = t(found.dataset.t ?? "");
}
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  await showState();
  // The list only changes with the link, or with a run that starts or ends.
  if ("token" in changes || "instance" in changes || "ended" in changes) await showMatches();
});
void show();
