// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where an import stands, in words: the same for the box on FACEIT's page and the popup.

import type { Local, Sent, Single } from "./state";

export type Button = "resume" | "skip" | "stop" | "open" | "close";

export interface View {
  /** Changes with what is told, even in the same words. */
  id: number;
  tone: "ask" | "wait" | "ok" | "error";
  title: string;
  text: string;
  note: string;
  progress: string;
  buttons: Button[];
}

export const t = (key: string, ...values: (string | number)[]): string =>
  chrome.i18n.getMessage(key, values.map(String));

/** `key_one` or `key_other`, with the number. */
export function plural(key: string, count: number): string {
  const rule = new Intl.PluralRules(chrome.i18n.getUILanguage()).select(count);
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

/** `onMatch`: shown on the match's own page. */
export function runView(state: Local, onMatch: boolean): View | null {
  const { run, ended, sent } = state;
  const failures = failuresText(sent);
  if (run) {
    const view: View = {
      id: 0,
      tone: "wait",
      title: t("sending_title"),
      text: "",
      note: join(run.notice === null ? "" : noticeText(run.notice), failures),
      progress: t("progress", run.total - run.todo.length + 1, run.total),
      buttons: [...(onMatch ? [] : (["resume"] as const)), "skip", "stop"],
    };
    if (run.phase === "sending") return { ...view, buttons: ["stop"] };
    if (run.phase === "busy") {
      // No answer is the wait itself, not a download gone wrong.
      const down = run.notice === "unreachable";
      const note = down ? failures : view.note;
      const title = t(down ? "down_title" : "busy_title");
      return { ...view, title, text: t(down ? "down_text" : "busy_text"), note };
    }
    const tone = run.notice === null || GOOD_NOTICES.has(run.notice) ? "ask" : "error";
    const title = t(onMatch ? "click_title" : "away_title");
    return { ...view, tone, title, text: t("click_text") };
  }
  if (!ended || ended.why === "stopped") return null;
  const done = ended.why === "done";
  const timeout = ended.why === "timeout";
  let text = "";
  if (timeout) text = t("ended_timeout");
  else if (!done) text = join(reasonText(ended.why), t("download_kept"));
  return {
    id: ended.at,
    tone: done ? "ok" : "error",
    title: t(done ? "done_title" : "ended_title"),
    text,
    note: join(plural("demos_sent", ended.sent), failures),
    progress: "",
    buttons: ["open", "close"],
  };
}

/** A demo sent outside a run, or one that failed afterwards. */
export function singleView({ what, at }: Single, sent: Sent[]): View {
  const ok = what === "sent";
  const bad = what === "failed" ? "single_failed" : "single_not_sent";
  const failures = failuresText(sent);
  const why = what === "failed" ? "" : join(reasonText(what), t("download_kept"));
  return {
    id: at,
    tone: ok ? "ok" : "error",
    title: t(ok ? "single_sent" : bad),
    text: ok ? "" : why,
    note: failures,
    progress: "",
    buttons: ["open", "close"],
  };
}

/** What the popup shows: the run, how it ended, or a failure nobody may have seen. */
export function popupView(state: Local): View | null {
  const failed = state.sent.find((demo) => demo.failed !== null);
  return (
    runView(state, true) ??
    (failed ? singleView({ what: "failed", at: failed.at }, state.sent) : null)
  );
}
