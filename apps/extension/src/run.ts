// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The import of FACEIT matches. The player clicks "Watch demo" and passes FACEIT's own check;
// this only sees the download that starts, hands its link to the linked instance, and cancels the
// download once the instance took it. It never acts on FACEIT's page.

import { getUpload, type Link, type Match, Refused, sendLink } from "./api";
import { demoFile, demoMatch, fileMatch, mayComeFromFaceit } from "./faceit";
import {
  BATCH,
  type Ended,
  FINAL,
  load,
  type Run,
  runTab,
  runTabMatch,
  type Sent,
  save,
  setRunTab,
  update,
} from "./state";
import { held, list, without } from "./waiting";

export const ALARM = "untraded";
export const RUN_LIMIT = 60 * 60_000; // a run nobody moves
const KEPT = 40; // demos remembered at most
const FAILURE_LIMIT = 24 * 60 * 60_000; // a failure, until it is old news
const FOLLOW_LIMIT = 15 * 60_000; // a demo sent, until it is fetched
const NEW = 60_000; // a download just started
const DOUBLE_CLICK = 1000;
const AGAIN = 15_000; // the same demo, downloaded twice in a row
const SENDING_LIMIT = 60_000; // longer than a call: the background script was stopped meanwhile

/** A demo that will not do better another time. */
const HOPELESS = new Set(["corrupt", "not_a_demo"]);
const LAST = 300; // matches remembered at most

const addLast = (last: string[], ids: string[]): string[] =>
  [...last.filter((id) => !ids.includes(id)), ...ids].slice(-LAST);

/** The most recent ones first, in the order they were played: a report compares a match with those
 * before it, so the first import must bring some that follow one another. Then the others, the
 * oldest first, before they are gone. An instance lists the newest first. Those to leave for last
 * would otherwise come first again at each import, and hold the others back. */
function inOrder(items: Match[], last: string[]): Match[] {
  const put = new Set(last);
  const newest = items.filter((match) => !put.has(match.id));
  return [
    ...newest.slice(0, BATCH).toReversed(),
    ...newest.slice(BATCH).toReversed(),
    ...items.filter((match) => put.has(match.id)).toReversed(),
  ];
}

const reasonOf = (error: unknown): string => {
  if (error instanceof Refused) return error.reason;
  console.error(error);
  return "unreachable";
};

/** Saves the run, unless the player stopped it meanwhile. Tells whether it goes on. */
const put = (run: Run): Promise<boolean> => update((now) => now.run && { run });

const patchRun = (change: Partial<Run>): Promise<boolean> =>
  update(({ run }) => run && { run: { ...run, ...change } });

/** The path of the page a tab shows, when it is on FACEIT: only our own script there answers. */
async function faceitPath(tab: number): Promise<string | null> {
  const path: unknown = await chrome.tabs.sendMessage(tab, { type: "ping" }).catch(() => null);
  return typeof path === "string" ? path : null;
}

async function end(why: string, left: number | null = null): Promise<void> {
  await update(({ run }) => {
    if (!run) return null;
    const ended: Ended = { why, sent: run.sent, total: run.total, at: Date.now(), left };
    return { run: null, ended };
  });
}

/** Opens the current match in a new tab: a browser may hold back a second download started from
 * the same one. Then closes the tab of the match before, if it still shows it. */
async function openMatch(run: Run): Promise<void> {
  const match = run.todo[0];
  if (!match) return;
  const before = await runTab();
  const beforeMatch = await runTabMatch();
  const tab = await chrome.tabs.create({ url: match.url, active: true });
  await setRunTab(tab.id ?? null, match.id);
  if (before === null) return;
  // A tab the player took elsewhere stays open.
  const path = await faceitPath(before);
  if (path?.includes(beforeMatch)) await chrome.tabs.remove(before).catch(() => {});
}

/** Asks the instance whether it takes a link now, and what is still to import. */
async function check(
  link: Link,
  run: Run,
): Promise<{ run: Run; final: string | null; left?: number | null }> {
  try {
    const now = await list(link);
    if (now.refusal !== null && FINAL.has(now.refusal)) {
      return { run, final: now.refusal, left: now.faceit === "ok" ? now.items.length : null };
    }
    const left = new Set(now.items.map((item) => item.id));
    const todo = now.faceit === "ok" ? run.todo.filter((match) => left.has(match.id)) : run.todo;
    return { run: { ...run, todo, phase: now.refusal === null ? "click" : "busy" }, final: null };
  } catch (error) {
    const reason = reasonOf(error);
    if (FINAL.has(reason)) return { run, final: reason };
    // No answer: wait for one, rather than ask for a click that leads nowhere.
    return { run: { ...run, phase: "busy", notice: "unreachable" }, final: null };
  }
}

/** Goes on with what is left to import, in a new tab. */
async function next(link: Link, run: Run): Promise<void> {
  if (run.todo.length === 0) {
    if (await put(run)) await end("done");
    return;
  }
  if (!(await put({ ...run, phase: "opening" }))) return;
  const checked = await check(link, run);
  if (!(await put({ ...checked.run, phase: "opening" }))) return;
  if (checked.final !== null) return end(checked.final, checked.left);
  if (checked.run.todo.length === 0) return end("done");
  try {
    await openMatch(checked.run);
  } finally {
    await patchRun({ phase: checked.run.phase });
  }
}

/** Starts with the first `count` matches, in the order above. */
export async function start(count: number): Promise<void> {
  const { link, run, last } = await load();
  if (!link || run) return;
  const { items: all, refusal } = await list(link);
  const items = inOrder(all, last).slice(0, count);
  if (refusal !== null && FINAL.has(refusal)) throw new Refused(refusal);
  if (items.length === 0) return;
  const fresh: Run = {
    todo: items,
    total: items.length,
    sent: 0,
    phase: refusal === null ? "click" : "busy",
    notice: null,
    touched: Date.now(),
  };
  await setRunTab(null);
  const begun = await update((now) =>
    now.run || now.token !== link.token
      ? null
      : {
          run: fresh,
          ended: null,
          single: null,
          // Those of the import before may still be on their way.
          sent: now.sent.filter((demo) => demo.failed === null),
          // Those gone from the list, for good or for an import.
          last: now.last.filter((id) => all.some((match) => match.id === id)),
        },
  );
  if (begun) await openMatch(fresh);
}

export const stop = (): Promise<void> => end("stopped");

/** Skips the current match. `asked`: when the player did, so that a double click skips one. */
export async function skip(asked: number): Promise<void> {
  const { link, run } = await load();
  if (!link || !run || run.phase === "sending" || run.phase === "opening") return;
  if (asked - run.touched < DOUBLE_CLICK) return;
  const skipped = run.todo.slice(0, 1).map((match) => match.id);
  await update((now) => now.run && { last: addLast(now.last, skipped) });
  await next(link, { ...run, todo: run.todo.slice(1), notice: null, touched: Date.now() });
}

/** Shows the current match's tab, or opens it again. */
export async function resume(): Promise<void> {
  if (!(await patchRun({ touched: Date.now() }))) return;
  const { run } = await load();
  const match = run?.todo[0];
  if (!match) return;
  const tab = await runTab();
  if (tab !== null && (await faceitPath(tab))?.includes(match.id)) {
    const shown = await chrome.tabs.update(tab, { active: true });
    if (shown) await chrome.windows.update(shown.windowId, { focused: true });
    return;
  }
  await setRunTab(null);
  await openMatch(run);
}

/** The instance took the link: the browser's own download has no use any more. A file already
 * complete is the player's: it stays. */
async function dropDownload(id: number): Promise<void> {
  const [item] = await chrome.downloads.search({ id });
  if (item?.state !== "in_progress") return;
  await chrome.downloads.cancel(id).catch(() => {});
  await chrome.downloads.erase({ id }).catch(() => []);
}

/** Whether the player just started it. A browser may announce its whole history when it starts. */
export const isNew = (item: chrome.downloads.DownloadItem): boolean =>
  item.state !== "interrupted" && Math.abs(Date.now() - Date.parse(item.startTime)) < NEW;

export async function onDownload(item: chrome.downloads.DownloadItem): Promise<void> {
  const url = item.finalUrl || item.url;
  const faceitId = demoMatch(url);
  if (faceitId === null || item.incognito || !mayComeFromFaceit(item.referrer)) return;
  const file = demoFile(url);
  await expire();
  const { link, run, ended, always, sent: before } = await load();
  if (!link) return;
  // A second click on the demo just sent, not a download wanted after the import was stopped.
  const again = (demo: Sent) =>
    demo.file === file && demo.failed === null && Date.now() - demo.at < AGAIN;
  const importing = run !== null || always || ended?.why === "done";
  const expected = run?.todo[0]?.id === faceitId;
  if (importing && !expected && before.some(again)) return dropDownload(item.id);
  if (run && !expected && !always) {
    await patchRun({ notice: "other_match" });
    return;
  }
  if (!expected && !always) return; // outside a run, downloads are left alone

  if (run && expected) {
    await patchRun({ phase: "sending", notice: null, touched: Date.now() });
  }
  let upload: string;
  try {
    upload = await sendLink(link, url);
  } catch (error) {
    return refused(link, faceitId, reasonOf(error), expected);
  }
  const taken: Sent = { upload, file, at: Date.now(), failed: null };
  await update((now) =>
    now.token === link.token
      ? { sent: [...now.sent, taken].slice(-KEPT), waiting: without(now, faceitId) }
      : null,
  );
  await dropDownload(item.id);

  // The player may have stopped the run while the link was on its way.
  const now = (await load()).run;
  if (!now) return save({ single: { what: "sent", at: Date.now() } });
  const todo = now.todo.filter((match) => match.id !== faceitId);
  const counted = now.sent + (now.todo.length - todo.length);
  const moved: Run = { ...now, todo, sent: counted };
  if (!expected) {
    await put(moved);
    return;
  }
  await next(link, { ...moved, notice: "sent", touched: Date.now() });
}

/** The link was not taken. The browser's download goes on, untouched, and the player is told. */
async function refused(
  link: Link,
  faceitId: string,
  reason: string,
  expected: boolean,
): Promise<void> {
  await update((now) => {
    if (now.token !== link.token) return null;
    if (reason === "already") return { waiting: without(now, faceitId) };
    return FINAL.has(reason) || reason === "busy" ? { waiting: held(now, reason) } : null;
  });
  const { run } = await load();
  if (!run || !expected || run.todo[0]?.id !== faceitId) {
    if (run) await patchRun({ notice: reason });
    else await save({ single: { what: reason, at: Date.now() } });
    return;
  }
  if (FINAL.has(reason)) return end(reason);
  if (reason === "already") {
    return next(link, { ...run, todo: run.todo.slice(1), notice: "already", touched: Date.now() });
  }
  if (reason === "busy") await patchRun({ phase: "busy", notice: "busy_kept" });
  else await patchRun({ phase: "click", notice: reason });
}

/** Ends a run nobody has moved for long, and takes back one caught between two steps when the
 * background script was stopped. */
async function expire(): Promise<void> {
  const { run } = await load();
  if (!run) return;
  const idle = Date.now() - run.touched;
  if (idle > RUN_LIMIT) await end("timeout");
  else if (run.phase === "sending" && idle > SENDING_LIMIT) {
    await patchRun({ phase: "click", notice: "interrupted" });
  } else if (run.phase === "opening" && idle > SENDING_LIMIT) {
    await patchRun({ phase: "busy", notice: null }); // the tick that follows asks the instance
  }
}

/** Asks what became of the demos sent: their download was cancelled, so a failure must be told. */
export async function follow(): Promise<void> {
  const { link, sent } = await load();
  if (!link) return;
  const news = new Map<string, string | null>(); // upload: why it failed, or null once fetched
  for (const { upload, at, failed } of sent) {
    const age = Date.now() - at;
    if (failed !== null) {
      if (age > FAILURE_LIMIT) news.set(upload, null);
      continue;
    }
    try {
      const { state, reason } = await getUpload(link, upload);
      if (state === "ready") news.set(upload, null);
      else if (state === "refused" || state === "failed") news.set(upload, reason ?? "failed");
      else if (age > FOLLOW_LIMIT) news.set(upload, null);
    } catch (error) {
      if (age > FOLLOW_LIMIT) news.set(upload, null);
      if (reasonOf(error) === "unreachable") break; // the others at the next tick
    }
  }
  if (news.size === 0) return;
  const failures = [...news.values()].some((why) => why !== null);
  await update((now) =>
    now.token !== link.token
      ? null
      : {
          sent: now.sent
            .filter(({ upload }) => news.get(upload) !== null)
            .map((demo) => ({ ...demo, failed: news.get(demo.upload) ?? demo.failed })),
          last: addLast(
            now.last,
            now.sent.flatMap(({ upload, file }) => {
              const id = fileMatch(file);
              return id !== null && HOPELESS.has(news.get(upload) ?? "") ? [id] : [];
            }),
          ),
          ...(failures && !now.run ? { single: { what: "failed", at: Date.now() } } : {}),
        },
  );
}

/** Every half-minute while something is going on. */
export async function tick(): Promise<void> {
  await expire();
  const { link, run } = await load();
  if (!link || run?.phase !== "busy") return;
  const checked = await check(link, { ...run, notice: null });
  if (!(await put(checked.run))) return;
  if (checked.final !== null) return end(checked.final, checked.left);
  const match = checked.run.todo[0];
  if (!match) return end("done");
  // The match on screen came by another way meanwhile: show the next one.
  if (match.id !== run.todo[0]?.id) await openMatch(checked.run);
}

/** Whether `tick` still has something to do. */
export async function active(): Promise<boolean> {
  const { link, run, sent } = await load();
  return link !== null && (run !== null || sent.some((demo) => demo.failed === null));
}

export async function setLink(instance: string, token: string | null): Promise<void> {
  await end("stopped");
  await setRunTab(null);
  await update((now) => {
    // The theme is the instance's. "Always send" was chosen for one account, and a new token may
    // be another's: the player is asked again.
    const same = token !== null && now.instance === instance;
    const choices = { always: false, asked: false, theme: same ? now.theme : null };
    const none = { sent: [], single: null, ended: null, last: [], waiting: null };
    // No route lets a token revoke itself: the instance goes on showing the link, unless it has
    // ended it already.
    const linked = now.token !== null && now.waiting?.refusal !== "unauthorized";
    const leaving = linked && (token === null || now.instance !== instance);
    const former = leaving ? now.instance : now.left;
    const left = token !== null && former === instance ? null : former;
    return { instance, token, left, ...none, ...choices };
  });
}
