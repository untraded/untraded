// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where an import stands, in words: the same for the box on FACEIT's page and the popup.

import type { Matches } from "./api";
import { BATCH, type Ended, type Local, type Run, type Sent, type Single } from "./state";
import { waitingCount } from "./waiting";

/** The instance's pages a button opens: the reports, where the player gives their consent, where
 * they link the extension, and where a demo that failed says why. */
export const PAGES = {
  open: "/sessions",
  consent: "/welcome",
  settings: "/settings#extension",
  upload: "/upload",
} as const;
export type Page = keyof typeof PAGES;

export type Button = "resume" | "stop" | "skip" | "close" | Page;

export interface View {
  /** Changes with what is told, even in the same words. */
  id: number | string;
  tone: "ask" | "wait" | "ok" | "error";
  title: string;
  text: string;
  note: string;
  progress: string;
  /** Matches behind, and in all. 0 outside an import. */
  done: number;
  total: number;
  buttons: Button[];
}

/** Where it is shown: the match's own page, the page of the match before (about to close), another
 * page of the import's tab, or the popup. */
export type Place = "match" | "before" | "away" | "popup";

export const t = (key: string, ...values: (string | number)[]): string =>
  chrome.i18n.getMessage(key, values.map(String));

/** `key_one` or `key_other`, with the number. */
export function plural(key: string, count: number): string {
  const rule = new Intl.PluralRules(t("lang")).select(count);
  return t(`${key}_${rule === "one" ? "one" : "other"}`, count);
}

/** A refusal code, in words. */
export const reasonText = (code: string): string => t(`reason_${code}`) || t("reason_unknown");

const GOOD_NOTICES = new Set(["sent", "already"]);
const join = (...parts: string[]): string => parts.filter(Boolean).join(" ");

/** A notice of its own, or a refusal: then the browser's download was left alone. `same`: it is
 * about a map of the match on screen, not about the match before. */
const noticeText = (notice: string, same: boolean): string =>
  (same && t(`notice_${notice}_map`)) ||
  t(`notice_${notice}`) ||
  join(reasonText(notice), t("download_kept"));

function failuresText(sent: Sent[]): string {
  const failed = sent.filter((demo) => demo.failed !== null).length;
  return failed > 0 ? plural("demos_failed", failed) : "";
}

/** The button that stands out: the one thing to do, if it is a button. */
export const isPrimary = (view: View, button: Button): boolean =>
  button in PAGES || (button === "resume" && view.tone !== "wait");

/** The refusals the player can get round by sending the demo's file. */
const BY_FILE = new Set(["failed", "bad_link"]);

/** The page that helps with a refusal, or the reports. */
const pageFor = (why: string): Page => {
  if (why === "consent") return "consent";
  if (BY_FILE.has(why)) return "upload";
  return why === "unauthorized" ? "settings" : "open";
};

/** The match on screen: 2 of 5. */
const current = (run: Run): number => run.total - run.todo.length + 1;

/** The icon's badge: where the import stands or, without one, how many matches wait. A browser
 * shows four characters at most. */
export function badge(state: Local): string {
  const { run } = state;
  if (!run) return String(waitingCount(state) || "");
  if (run.todo.length === 0) return "";
  const text = `${current(run)}/${run.total}`;
  return text.length > 4 ? String(current(run)) : text;
}

function importView(run: Run, failures: string, place: Place): View {
  const here = place === "match";
  const match = run.held ?? run.todo[0];
  // The map to click, in a best-of-three some of whose maps are there: the first one missing.
  const map = match?.maps?.find((number) => !match.did?.includes(number));
  const keep = t(here ? "keep_tab" : "keep_match_tab");
  const view: View = {
    id: 0,
    tone: "wait",
    title: t("sending_title"),
    text: keep,
    note: join(run.notice === null ? "" : noticeText(run.notice, !!match?.did?.length), failures),
    progress: t("progress", Math.min(current(run), run.total), run.total),
    done: run.total - run.todo.length,
    total: run.total,
    buttons: [...(here ? [] : (["resume"] as const)), "stop", "skip"],
  };
  if (run.phase === "sending") return { ...view, buttons: ["stop"] };
  if (run.phase === "opening") {
    // Its page is there already.
    if (here) return { ...view, title: t("opening_title"), buttons: ["stop"] };
    const sent = run.notice === "sent";
    return {
      ...view,
      tone: sent ? "ok" : "wait",
      title: t(sent ? "sent_title" : "opening_title"),
      progress: t("progress", view.done, run.total), // still the match before
      // While the instance is asked, or with another map of this match, no page is about to open,
      // nor this one to close.
      text:
        run.held || !match || match.did?.length
          ? t("opening_check")
          : t(place === "before" ? "opening_closes" : "opening_text"),
      note: sent ? failures : view.note,
      buttons: ["stop"],
    };
  }
  if (run.phase === "busy") {
    // No answer is the wait itself, not a download gone wrong.
    const down = run.notice === "unreachable";
    const note = down ? failures : view.note;
    const title = t(down ? "down_title" : "busy_title");
    return { ...view, title, text: t(down ? "down_text" : "busy_text"), note };
  }
  const tone = run.notice === null || GOOD_NOTICES.has(run.notice) ? "ask" : "error";
  const away = map ? t("away_map_title", map) : t("away_title");
  const titles = {
    match: map ? t("click_map_title", map) : t("click_title"),
    popup: map ? t("click_map_title", map) : t("click_title_popup"),
    before: away,
    away,
  };
  return { ...view, tone, title: titles[place], text: join(t("click_text"), keep, t("gone_text")) };
}

/** Why an import ended before its time. Between two matches, no download is under way. */
function whyText({ why, left }: Ended): string {
  if (why === "done" || why === "stopped") return "";
  if (why === "timeout") return t("ended_timeout");
  return join(reasonText(why), typeof left === "number" ? "" : t("download_kept"));
}

/** The import, or how it ended. */
export function runView(state: Local, place: Place): View | null {
  const { run, ended, sent } = state;
  const failures = failuresText(sent);
  if (run) return importView(run, failures, place);
  if (!ended || ended.why === "stopped") return null;
  const done = ended.why === "done";
  return {
    id: ended.at,
    tone: done ? "ok" : "error",
    title: t(done ? "done_title" : "ended_title"),
    text: join(
      whyText(ended),
      plural("demos_sent", ended.sent),
      ended.left ? plural("left", ended.left) : "",
      done ? t("close_tab") : "",
    ),
    note: failures,
    progress: "",
    done: 0,
    total: 0,
    buttons: [pageFor(ended.why), "close"],
  };
}

const alone = { note: "", progress: "", done: 0, total: 0 };

/** On the page of a match that waits, when the player chose to always send. */
export const offerView = (match: string): View => ({
  ...alone,
  id: match,
  tone: "ask",
  title: t("offer_title"),
  text: join(t("offer_text"), t("click_text"), t("keep_tab")),
  buttons: ["close"],
});

/** On a match's page in a private window, where a click sends nothing. */
export const privateView = (): View => ({
  ...alone,
  id: "private",
  tone: "wait",
  title: t("private_title"),
  text: t("private_text"),
  buttons: ["close"],
});

/** A demo sent outside a run, or one that failed afterwards. */
export function singleView({ what, at }: Single, sent: Sent[]): View {
  const ok = what === "sent";
  const bad = what === "failed" ? "single_failed" : "single_not_sent";
  const why = what === "failed" ? "" : join(reasonText(what), t("download_kept"));
  return {
    id: at,
    tone: ok ? "ok" : "error",
    title: t(ok ? "sent_title" : bad),
    text: ok ? t("close_tab") : why,
    note: failuresText(sent),
    progress: "",
    done: 0,
    total: 0,
    buttons: [pageFor(what), "close"],
  };
}

/** The popup's last screen of an import: a number, what it counts, and what went wrong. */
export interface End {
  title: string;
  count: number;
  label: string;
  text: string;
  note: string;
  /** What its button opens. */
  page: Page;
}

const END_SHOWN = 60 * 60_000;

function endView({ ended, sent, run }: Local): End | null {
  if (run || !ended || Date.now() - ended.at > END_SHOWN) return null;
  // Stopped before it did anything: nothing to tell.
  if (ended.why === "stopped" && ended.sent === 0) return null;
  const done = ended.why === "done";
  const passed = done ? Math.max(0, ended.total - ended.sent) : 0;
  return {
    title: t(done ? "done_title" : "ended_title"),
    count: ended.sent,
    label: plural("sent_count", ended.sent),
    text: join(whyText(ended), passed > 0 ? plural("passed", passed) : ""),
    note: failuresText(sent),
    page: pageFor(ended.why),
  };
}

/** What the popup needs to know. The token is not part of it. */
export interface PopupState {
  instance: string;
  linked: boolean;
  always: boolean;
  /** The player has not been offered to always send yet. */
  offer: boolean;
  /** The instance just left, which still shows the extension as linked. */
  left: string | null;
  /** Addresses the browser has not allowed. */
  missing: string[];
  run: View | null;
  end: End | null;
  /** Demos sent that failed afterwards. */
  failures: string;
}

export const popupState = (state: Local, missing: string[]): PopupState => ({
  instance: state.instance,
  linked: state.link !== null,
  always: state.always,
  left: state.left,
  offer: state.link !== null && !state.always && !state.asked,
  missing,
  run: state.run && runView(state, "popup"),
  end: endView(state),
  failures: failuresText(state.sent),
});

/** What is left once an import has ended, and why it cannot be imported now if `end` does not
 * already say so. Nothing without a list. */
export function leftText(end: End, matches: Matches | string | null): string {
  const ready = matches === null ? null : readyView(matches);
  if (!ready || ready.count === null) return "";
  const held = !ready.actions.includes("all") && !end.text.includes(ready.text);
  return join(plural("left", ready.count), held ? ready.text : "");
}

export type ReadyAction = "recent" | "all" | "retry" | Page;

/** The popup's list of matches: how many there are, and what to do about it. */
export interface Ready {
  count: number | null;
  title: string;
  text: string;
  /** The first one stands out. */
  actions: ReadyAction[];
}

/** What the player can do about a refusal. */
const REMEDY: Record<string, ReadyAction> = {
  consent: "consent",
  unauthorized: "settings",
  unreachable: "retry",
  unknown: "retry",
};

/** `matches`: the list, or why there is none. */
export function readyView(matches: Matches | string): Ready {
  const list = typeof matches === "string" ? null : matches;
  const refusal = list ? list.refusal : String(matches);
  const count = list?.items.length ?? 0;
  if (refusal !== null && refusal !== "busy") {
    const remedy = REMEDY[refusal];
    const actions = remedy ? [remedy] : [];
    const why = reasonText(refusal);
    if (count > 0) return { count, title: plural("to_import", count), text: why, actions };
    return { count: null, title: why, text: "", actions };
  }
  if (count > 0) {
    const order = count > BATCH ? t("recent_first", BATCH) : "";
    return {
      count,
      title: plural("to_import", count),
      text: refusal === "busy" ? t("reason_busy") : join(t("ready_text"), order),
      actions: count > BATCH ? ["recent", "all"] : ["all"],
    };
  }
  const faceit = list?.faceit ?? "unavailable";
  if (faceit === "ok") {
    return { count: null, title: t("none_title"), text: t("none_text"), actions: ["open"] };
  }
  const actions: ReadyAction[] = faceit === "unavailable" ? ["retry"] : [];
  return { count: null, title: t(`faceit_${faceit}`), text: "", actions };
}
