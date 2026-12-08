// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where an import stands, in words: the same for the box on FACEIT's page and the popup.

import type { Matches } from "./api";
import type { Ended, Local, Run, Sent, Single } from "./state";

export type Button = "resume" | "stop" | "skip" | "open" | "close";

export interface View {
  /** Changes with what is told, even in the same words. */
  id: number;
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

/** A notice of its own, or a refusal: then the browser's download was left alone. */
const noticeText = (notice: string): string =>
  t(`notice_${notice}`) || join(reasonText(notice), t("download_kept"));

function failuresText(sent: Sent[]): string {
  const failed = sent.filter((demo) => demo.failed !== null).length;
  return failed > 0 ? plural("demos_failed", failed) : "";
}

/** The button that stands out: the one thing to do, if it is a button. */
export const isPrimary = (view: View, button: Button): boolean =>
  button === "open" || (button === "resume" && view.tone !== "wait");

/** The match on screen: 2 of 5. */
const current = (run: Run): number => run.total - run.todo.length + 1;

/** The icon's badge. A browser shows four characters at most. */
export function badge(run: Run | null): string {
  if (!run || run.todo.length === 0) return "";
  const text = `${current(run)}/${run.total}`;
  return text.length > 4 ? String(current(run)) : text;
}

function importView(run: Run, failures: string, place: Place): View {
  const here = place === "match";
  const keep = t(here ? "keep_tab" : "keep_match_tab");
  const view: View = {
    id: 0,
    tone: "wait",
    title: t("sending_title"),
    text: keep,
    note: join(run.notice === null ? "" : noticeText(run.notice), failures),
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
      text: t(place === "before" ? "opening_closes" : "opening_text"),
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
  const titles = {
    match: t("click_title"),
    popup: t("click_title_popup"),
    before: t("away_title"),
    away: t("away_title"),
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
    buttons: ["open", "close"],
  };
}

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
    buttons: ["open", "close"],
  };
}

/** The popup's last screen of an import: a number, what it counts, and what went wrong. */
export interface End {
  title: string;
  count: number;
  label: string;
  text: string;
  note: string;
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
  };
}

/** What the popup needs to know. The token is not part of it. */
export interface PopupState {
  instance: string;
  linked: boolean;
  always: boolean;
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

export type ReadyAction = "oldest" | "all" | "retry" | "open" | "settings";

/** The popup's list of matches: how many there are, and what to do about it. */
export interface Ready {
  count: number | null;
  title: string;
  text: string;
  /** The first one stands out. */
  actions: ReadyAction[];
}

/** How many matches the main button imports. */
export const BATCH = 5;

/** What the player can do about a refusal. */
const REMEDY: Record<string, ReadyAction> = {
  consent: "open",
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
    const first = count > 1 ? t("oldest_first") : "";
    return {
      count,
      title: plural("to_import", count),
      text: refusal === "busy" ? t("reason_busy") : join(t("ready_text"), first),
      actions: count > BATCH ? ["oldest", "all"] : ["all"],
    };
  }
  const faceit = list?.faceit ?? "unavailable";
  if (faceit === "ok") {
    return { count: null, title: t("none_title"), text: t("none_text"), actions: ["open"] };
  }
  const actions: ReadyAction[] = faceit === "unavailable" ? ["retry"] : [];
  return { count: null, title: t(`faceit_${faceit}`), text: "", actions };
}
