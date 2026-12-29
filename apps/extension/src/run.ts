// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The import of FACEIT matches. The player clicks "Watch demo" and passes FACEIT's own check;
// this only sees the download that starts, hands its link to the linked instance, and cancels the
// download once the instance took it. It never acts on FACEIT's page.

import { getUpload, isPlainHttp, type Link, type Match, Refused, sendLink } from "./api";
import { cameFrom, demoFile, demoMatch, fileMap, fileMatch, isKnownHost } from "./faceit";
import { sameLink } from "./mark";
import {
  BATCH,
  type Ended,
  FINAL,
  listensTo,
  load,
  pageOpenedAt,
  type Run,
  runTab,
  runTabMatch,
  runTabSince,
  type Sent,
  setPageOpened,
  setRunTab,
  type Todo,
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
const FRESH = 30 * 60_000; // the list is asked for this often, except without encryption
const AGAIN = 15_000; // the same demo, downloaded twice in a row
const COMING = 10_000; // a tab just opened, until its page answers
const PAGE_EVERY = 5000; // between two tabs a page of the instance has opened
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

/** What happened to a demo outside an import, if the player did not link to another account since. */
const note = (link: Link, what: string): Promise<boolean> =>
  update((now) => (now.token === link.token ? { single: { what, at: Date.now() } } : null));

/** The import's tab, if it still shows that match, or is on its way to it: its page answers only
 * once it is there. Null when it was closed, or has left the match. */
async function tabOf(match: Match): Promise<number | null> {
  const tab = await runTab();
  if (tab === null) return null;
  const path = await faceitPath(tab);
  if (path !== null) return path.includes(match.id) ? tab : null;
  if ((await runTabMatch()) !== match.id) return null;
  const now = await chrome.tabs.get(tab).catch(() => null);
  if (!now) return null;
  return now.status === "loading" || Date.now() - (await runTabSince()) < COMING ? tab : null;
}

/** Opens the current match in a new tab: a browser may hold back a second download started from
 * the same one. Then closes the tab of the match before, if it still shows it. */
async function openMatch(run: Run): Promise<void> {
  const match = run.todo[0];
  if (!match || !(await load()).run) return; // stopped, or linked to another account, meanwhile
  const before = await runTab();
  const beforeMatch = await runTabMatch();
  const tab = await chrome.tabs.create({ url: match.url, active: true });
  await setRunTab(tab.id ?? null, match.id);
  if (before === null) return;
  // A tab the player took elsewhere stays open.
  const path = await faceitPath(before);
  if (path?.includes(beforeMatch)) await chrome.tabs.remove(before).catch(() => {});
}

/** The match a map of which was just dealt with, for the instance to say whether it goes on. An
 * instance that never tells the maps apart has nothing to say: the match is done with. */
function hold(match: Todo | undefined, file: string, counted: boolean): Todo | null {
  if (!match?.maps) return null;
  return { ...match, did: [...(match.did ?? []), fileMap(file)], counted };
}

/** What is left of a match, from the instance's list: nothing once it is out of it, or once every
 * map it names was dealt with here. So each map is asked for once at most, and no match loops. */
function rest(match: Todo, listed: Match | undefined): Todo[] {
  if (!listed) return [];
  const { did = [] } = match;
  const maps = listed.maps?.filter((map) => !did.includes(map));
  if (did.length > 0 && !maps?.length) return [];
  return [maps ? { ...match, maps } : match];
}

/** Asks the instance whether it takes a link now, and what is still to import. */
async function check(
  link: Link,
  { held = null, ...others }: Run,
): Promise<{ run: Run; final: string | null; left?: number | null }> {
  const run: Run = { ...others, held: null };
  try {
    const now = await list(link);
    if (now.faceit === "ok") {
      const listed = new Map(now.items.map((item) => [item.id, item]));
      run.todo = (held ? [held, ...run.todo] : run.todo).flatMap((match) =>
        rest(match, listed.get(match.id)),
      );
    }
    if (now.refusal !== null && FINAL.has(now.refusal)) {
      return { run, final: now.refusal, left: now.faceit === "ok" ? now.items.length : null };
    }
    return { run: { ...run, phase: now.refusal === null ? "click" : "busy" }, final: null };
  } catch (error) {
    const reason = reasonOf(error);
    if (FINAL.has(reason)) return { run, final: reason };
    // No answer: wait for one, rather than ask for a click that leads nowhere.
    return { run: { ...run, phase: "busy", notice: "unreachable" }, final: null };
  }
}

/** Goes on with what is left to import: another map of the match on screen, which keeps its tab, or
 * the next match, in a new one. */
async function next(link: Link, run: Run): Promise<void> {
  if (run.todo.length === 0 && !run.held) {
    if (await put(run)) await end("done");
    return;
  }
  if (!(await put({ ...run, phase: "opening" }))) return;
  const checked = await check(link, run);
  if (!(await put({ ...checked.run, phase: "opening" }))) return;
  // The last match, and no map of it left: nothing more was wanted from the instance.
  if (run.todo.length === 0 && checked.run.todo.length === 0) return end("done");
  if (checked.final !== null) return end(checked.final, checked.left);
  const [match] = checked.run.todo;
  if (!match) return end("done");
  try {
    if (match.id !== run.held?.id || (await tabOf(match)) === null) await openMatch(checked.run);
  } finally {
    await patchRun({ phase: checked.run.phase });
  }
}

const isSame = (one: Link | null, other: Link): boolean =>
  one?.token === other.token && one.instance === other.instance;

/** Starts with the first `count` matches, in the order above. Gives back why there is nothing to
 * start, or null. `wanted`: only with that link. */
export async function start(count: number, wanted?: Link): Promise<string | null> {
  const { link, run, last } = await load();
  if (!link) return "unlinked";
  if (wanted && !isSame(link, wanted)) return "other_link";
  if (run) return null;
  const { items: all, refusal, faceit } = await list(link);
  const items = inOrder(all, last).slice(0, count);
  if (refusal !== null && FINAL.has(refusal)) throw new Refused(refusal);
  if (items.length === 0) return faceit === "ok" ? "nothing" : `faceit_${faceit}`;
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
    now.run || !isSame(now.link, link)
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
  if (!begun) return "other_link"; // or unlinked, meanwhile
  await openMatch(fresh);
  return null;
}

/** The same from a page of the instance, where the player does not see that an import is running:
 * its tab is shown. `mark`: the link of the account signed in on that page. Before anything is
 * opened, shown or asked, it must be the one here, or the matches would leave for another account.
 * Undefined, for no answer at all, when the page is not the linked instance's any more: the player
 * may link elsewhere while this waits for its turn, or for the instance. */
export async function startFromPage(
  origin: string,
  mark: unknown,
): Promise<string | null | undefined> {
  const state = await load();
  if (!listensTo(state, origin)) return undefined;
  const { link } = state;
  if (!link || !(await sameLink(mark, link.token))) return "other_link";
  let reason: string | null;
  try {
    reason = await startOrShow(link);
  } catch (error) {
    if (!(error instanceof Refused)) console.error(error);
    reason = error instanceof Refused ? error.reason : "unknown";
  }
  const now = await load();
  if (!listensTo(now, origin)) return undefined;
  return isSame(now.link, link) ? reason : "other_link"; // what it found is of the link before
}

async function startOrShow(link: Link): Promise<string | null> {
  await repair();
  const { run } = await load();
  const match = run?.todo[0];
  const opens = !match || (await tabOf(match)) === null;
  // Whatever the page does in between, linking again included.
  const since = Date.now() - (await pageOpenedAt());
  if (opens && since >= 0 && since < PAGE_EVERY) return "too_soon";
  if (run) await resume();
  else {
    const reason = await start(BATCH, link);
    if (reason !== null) return reason;
  }
  if (opens) await setPageOpened(Date.now());
  return null;
}

export const stop = (): Promise<void> => end("stopped");

/** Skips the current match. `asked`: when the player did, so that a double click skips one. */
export async function skip(asked: number): Promise<void> {
  if (await repair()) return; // what is on screen has just changed
  const { link, run } = await load();
  if (!link || !run || run.phase === "sending" || run.phase === "opening") return;
  if (asked - run.touched < DOUBLE_CLICK) return;
  const skipped = run.todo.slice(0, 1).map((match) => match.id);
  await update((now) => now.run && { last: addLast(now.last, skipped) });
  await next(link, { ...run, todo: run.todo.slice(1), notice: null, touched: Date.now() });
}

/** Shows the current match's tab, or opens it again. */
export async function resume(): Promise<void> {
  await repair();
  if (!(await patchRun({ touched: Date.now() }))) return;
  const { run } = await load();
  const match = run?.todo[0];
  if (!match) return;
  const tab = await tabOf(match);
  if (tab !== null) {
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
  if (faceitId === null || item.incognito) return;
  const from = cameFrom(item.referrer);
  if (from === "other") return;
  const file = demoFile(url);
  await repair();
  const { link, run, ended, always, waiting, sent: before } = await load();
  if (!link) return;
  // A second click on the demo just sent, not a download wanted after the import was stopped.
  const again = (demo: Sent) =>
    demo.file === file && demo.failed === null && Date.now() - demo.at < AGAIN;
  const importing = run !== null || always || ended?.why === "done";
  const expected = run?.todo[0]?.id === faceitId;
  const sent = !expected || run?.todo[0]?.did?.includes(fileMap(file)); // not the map asked for
  if (importing && sent && before.some(again)) return dropDownload(item.id);
  if (run && !expected && !always) {
    await patchRun({ notice: "other_match" });
    return;
  }
  if (!expected && !always) return; // outside a run, downloads are left alone
  // When the browser does not say where it comes from, only a demo on a host of FACEIT's is sent,
  // for the match asked for or one the instance waits for (not without encryption: the player may
  // have clicked nothing). Said rather than dropped in silence.
  const secure = !isPlainHttp(link.instance);
  const awaited = secure && waiting?.ids.includes(faceitId);
  if (from === null && !(isKnownHost(url) && (expected || awaited))) {
    // What the instance would most likely have answered, had it been sent.
    const fresh = secure && waiting && Date.now() - waiting.at < FRESH;
    const refusal = fresh ? waiting.refusal : null;
    const there = before.some((demo) => demo.file === file && demo.failed === null);
    const known = refusal !== null && FINAL.has(refusal) ? refusal : there ? "already" : null;
    const why = (isKnownHost(url) && known) || "origin";
    if (run) await patchRun({ notice: why });
    else await note(link, why);
    return;
  }

  if (run && expected) {
    await patchRun({ phase: "sending", notice: null, touched: Date.now() });
  }
  let upload: string;
  try {
    upload = await sendLink(link, url);
  } catch (error) {
    return refused(link, faceitId, file, reasonOf(error), expected);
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
  if (!now) {
    await note(link, "sent");
    return;
  }
  const match = now.todo.find((other) => other.id === faceitId);
  const todo = now.todo.filter((other) => other !== match);
  const moved: Run = { ...now, todo, sent: now.sent + (match && !match.counted ? 1 : 0) };
  if (!expected) {
    await put(moved);
    return;
  }
  moved.held = hold(match, file, true);
  await next(link, { ...moved, notice: "sent", touched: Date.now() });
}

/** The link was not taken. The browser's download goes on, untouched, and the player is told. */
async function refused(
  link: Link,
  faceitId: string,
  file: string,
  reason: string,
  expected: boolean,
): Promise<void> {
  await update((now) => {
    if (now.token !== link.token) return null;
    if (reason === "already") return { waiting: without(now, faceitId) };
    return FINAL.has(reason) || reason === "busy" ? { waiting: held(now, reason) } : null;
  });
  const { run } = await load();
  const match = run?.todo[0];
  if (!run || !expected || match?.id !== faceitId) {
    if (run) await patchRun({ notice: reason });
    else await note(link, reason);
    return;
  }
  if (FINAL.has(reason)) return end(reason);
  if (reason === "already") {
    const others: Run = { ...run, todo: run.todo.slice(1) };
    others.held = hold(match, file, match.counted ?? false);
    return next(link, { ...others, notice: "already", touched: Date.now() });
  }
  if (reason === "busy") await patchRun({ phase: "busy", notice: "busy_kept" });
  else await patchRun({ phase: "click", notice: reason });
}

/** Ends a run nobody has moved for long, and takes back one caught between two steps when the
 * background script was stopped. In turn: a run between two matches is then nobody's. */
async function expire(): Promise<void> {
  const { run } = await load();
  if (!run) return;
  const idle = Date.now() - run.touched;
  if (idle > RUN_LIMIT) await end("timeout");
  else if (run.phase === "sending" && idle > SENDING_LIMIT) {
    await patchRun({ phase: "click", notice: "interrupted" });
  } else if (run.phase === "opening") {
    await patchRun({ phase: "busy", notice: null }); // `goOn`, by the tick that follows, asks
  }
}

/** The same, before the player moves the run. If it was caught while the instance was asked whether
 * a match has other maps, asks again: that match is not in `todo` meanwhile. Tells whether it did. */
async function repair(): Promise<boolean> {
  await expire();
  const { link, run } = await load();
  if (!link || run?.phase !== "busy" || !run.held) return false;
  await goOn(link, run);
  return true;
}

/** Asks what became of the demos sent: their download was cancelled, so a failure must be told.
 * Without encryption, only during an import or once the player opens the popup (`asked`), as for
 * the list (`look`). */
export async function follow(asked = false): Promise<void> {
  const { link, run, sent } = await load();
  if (!link) return;
  const quiet = isPlainHttp(link.instance) && !run && !asked;
  const news = new Map<string, string | null>(); // upload: why it failed, or null once fetched
  for (const { upload, at, failed } of sent) {
    const age = Date.now() - at;
    if (failed !== null || quiet) {
      if (age > FAILURE_LIMIT) news.set(upload, null);
      continue;
    }
    try {
      const { state, reason } = await getUpload(link, upload);
      if (state === "ready") news.set(upload, null);
      else if (state === "refused" || state === "failed") news.set(upload, reason ?? "failed");
      else if (age > FOLLOW_LIMIT) news.set(upload, null);
    } catch (error) {
      const unreachable = reasonOf(error) === "unreachable";
      // Asked rarely without encryption: out of reach now, the instance may not be next time.
      if (age > (unreachable && asked ? FAILURE_LIMIT : FOLLOW_LIMIT)) news.set(upload, null);
      if (unreachable) break; // the others at the next tick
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
  if (link && run?.phase === "busy") await goOn(link, run);
}

/** Asks the instance whether a run that waits for it may go on. */
async function goOn(link: Link, run: Run): Promise<void> {
  const checked = await check(link, { ...run, notice: null });
  if (!(await put(checked.run))) return;
  if (checked.final !== null) return end(checked.final, checked.left);
  const match = checked.run.todo[0];
  if (!match) return end("done");
  // The match on screen came by another way meanwhile: show the next one.
  if (match.id !== run.todo[0]?.id && (await tabOf(match)) === null) await openMatch(checked.run);
}

/** Whether `tick` still has something to do. */
export async function active(): Promise<boolean> {
  const { link, run, sent } = await load();
  if (!link) return false;
  const follows = !isPlainHttp(link.instance) && sent.some((demo) => demo.failed === null);
  return run !== null || follows;
}

/** Ends the run too, at once: one starts in turn only, so what is in progress there finds no run,
 * or another token, and leaves things alone. `from`: only if a page of that origin may still ask.
 * Tells whether it did. */
export async function setLink(
  instance: string,
  token: string | null,
  from?: string,
): Promise<boolean> {
  const done = await update((now) => {
    if (from !== undefined && !listensTo(now, from)) return null;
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
    return { instance, token, left, run: null, ...none, ...choices };
  });
  if (done) await setRunTab(null);
  return done;
}
