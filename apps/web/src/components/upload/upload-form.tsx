// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { refreshWhenUp } from "@/components/upload/refresh-while";
import { type FileLabels, UploadFile } from "@/components/upload/upload-file";
import type { Locale } from "@/i18n/locale";
import type { UploadList, UploadRefusal } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { type PluralLabel, pluralLabel } from "@/lib/format";
import {
  ACCEPT,
  afterError,
  CHOOSE_FILES,
  type ChosenFile,
  faceitMatchId,
  fromLocalInput,
  guessPlayedAt,
  HEAD_BYTES,
  MODES,
  type Mode,
  refusedHere,
  type SendError,
  sameFile,
  sendError,
  startsLikeADemo,
  tally,
  toLocalInput,
} from "@/lib/upload";

/** The last mode chosen, offered first next time (a per-browser convenience). */
const MODE_KEY = "untraded_upload_mode";
/** How often to look again whether an analysis ended, while the next file is held. */
const LOOK_AGAIN_MS = 5_000;

export interface UploadLabels extends FileLabels {
  dropTitle: string;
  dropHint: string;
  choose: string;
  /** Choosing more files, once some are listed. */
  add: string;
  /** The date comes from the file: when it was written, often the download. */
  dateHint: string;
  /** The date comes from FACEIT, read from the match id in the file name. */
  dateFaceit: string;
  send: string;
  sendMany: PluralLabel;
  stop: string;
  /** What may still be sent today. */
  left: PluralLabel;
  /** With `{chosen}` and `{left}`: more files than the day allows. */
  over: string;
  /** One demo received, the only one sent. */
  done: string;
  /** The parts of the summary, once every file had its turn. */
  received: PluralLabel;
  refused: PluralLabel;
  unsent: PluralLabel;
  /** Said after the summary: the analyses are followed below; the rest can be tried again. */
  follow: string;
  again: string;
  /** Asked before a link of the page is followed while the queue runs. */
  leave: string;
}

/**
 * Sending demos, one or several: choosing them (button or drop), each with its own mode and start
 * time, then sending them one at a time as the raw body of `POST /api/uploads`, with a progress
 * bar (`XMLHttpRequest`, since `fetch` reports no upload progress). Every file chosen is listed
 * with where it is at, those refused before being sent included, and a summary closes the queue.
 *
 * The server analyses a few demos at once: past that, the next file waits here until one ends
 * (it is asked before each send, so no demo travels for nothing). What would refuse the others too
 * (the day's limit, the consent, the connection) ends the queue: they stay listed, unsent, and
 * can be sent again. The queue lives in this page: leaving it stops the queue, so the player is
 * asked first, by the browser or, for a link of the site, here (not for the browser's Back).
 *
 * A refusal known before sending (`disabled`) is said by the page, above. With `team` (a slug),
 * the demos are sent for that team (`?team=`): they count for the team alone.
 */
export function UploadForm({
  maxBytes,
  left,
  disabled,
  locale,
  labels,
  team,
  secondary = false,
}: {
  maxBytes: number;
  /** How many demos may still be sent today; `null` without a limit, or when it is not known. */
  left: number | null;
  disabled: boolean;
  locale: Locale;
  labels: UploadLabels;
  team?: string;
  /** Another way comes first on the page: choosing files is not its main action. */
  secondary?: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const [files, setFiles] = useState<ChosenFile[]>([]);
  /** The queue is running. */
  const [running, setRunning] = useState(false);
  /** The queue ran: its summary is said. */
  const [ended, setEnded] = useState(false);
  /** The files just refused, for the screen readers: their lines show it. */
  const [refusals, setRefusals] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const nextId = useRef(1);
  const preferred = useRef<Mode>("faceit");
  /** Stops the queue: the send under way, and the wait for an analysis. */
  const stopper = useRef<AbortController | null>(null);
  /** FACEIT is asked for one date at a time: it answers a few calls at once, no more. */
  const dates = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(MODE_KEY);
      if (saved && (MODES as readonly string[]).includes(saved)) preferred.current = saved as Mode;
    } catch {
      // No storage (private window): FACEIT stays first.
    }
    return () => stopper.current?.abort();
  }, []);

  useEffect(() => {
    if (!running) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    // A link of the site does not unload the page: the browser would say nothing.
    const ask = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank") return;
      // A place in this page (the skip link): nothing is left.
      if (link.href.split("#")[0] === window.location.href.split("#")[0]) return;
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (window.confirm(labels.leave)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", ask, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", ask, true);
    };
  }, [running, labels.leave]);

  function change(id: number, what: Partial<ChosenFile>) {
    setFiles((all) => all.map((f) => (f.id === id ? { ...f, ...what } : f)));
  }

  function add(chosen: FileList) {
    if (disabled || running || chosen.length === 0) return;
    const now = Date.now();
    // What a finished queue received or refused was said: a new choice starts from the rest.
    const kept = ended ? files.filter((f) => f.state === "ready") : files;
    const added: ChosenFile[] = [];
    for (const file of Array.from(chosen)) {
      if ([...kept, ...added].some((f) => sameFile(f.file, file))) continue;
      const error = refusedHere(file.name, file.size, maxBytes);
      added.push({
        id: nextId.current++,
        file,
        mode: faceitMatchId(file.name) ? "faceit" : preferred.current,
        date: toLocalInput(guessPlayedAt(file.lastModified, now)),
        dateFrom: "file",
        state: error ? "refused" : "ready",
        error,
        sent: 0,
      });
    }
    setEnded(false);
    setFiles([...kept, ...added]);
    setRefusals(
      added
        .filter((f) => f.error !== null)
        .map((f) => refusal(f.file, f.error as SendError))
        .join(" ") || null,
    );
    for (const { id, file, state } of added) {
      const match = state === "ready" ? faceitMatchId(file.name) : null;
      if (match) dates.current = dates.current.then(() => faceitDate(id, match));
    }
  }

  /** A file that did not go through, in words: refused for good, or not sent this time. */
  function refusal(file: File, error: SendError, state: "refused" | "ready" = "refused") {
    return `${file.name}: ${labels.states[state]}. ${labels.errors[error] ?? labels.errors.unknown}`;
  }

  /** The start of a FACEIT match, from FACEIT: the file's own date is when it was downloaded. */
  async function faceitDate(id: number, match: string) {
    try {
      const response = await fetch(
        `${PUBLIC_API_PATH}/uploads/faceit/${encodeURIComponent(match)}`,
      );
      if (!response.ok) return;
      const { played_at } = (await response.json()) as { played_at: string | null };
      const start = played_at ? new Date(played_at) : null;
      if (!start || Number.isNaN(start.getTime())) return;
      setFiles((all) =>
        all.map((f) =>
          // Changed by the player, or on its way since: their date stands.
          f.id === id && f.dateFrom === "file" && f.mode === "faceit" && f.state === "ready"
            ? { ...f, date: toLocalInput(start), dateFrom: "faceit" }
            : f,
        ),
      );
    } catch {
      // FACEIT out of reach: the file's date stays, with its warning.
    }
  }

  /** What would refuse a demo now; `null` when nothing would, or when the API does not say. */
  async function refusalNow(signal: AbortSignal): Promise<UploadRefusal | "signed_out" | null> {
    const path = team ? `/teams/${encodeURIComponent(team)}/uploads` : "/uploads";
    try {
      const response = await fetch(`${PUBLIC_API_PATH}${path}`, { cache: "no-store", signal });
      if (response.status === 401) return "signed_out";
      return response.ok ? ((await response.json()) as UploadList).refusal : null;
    } catch {
      return null;
    }
  }

  /** Sends one file: `null` once received, else why not; `aborted` when the player stopped. */
  function post(entry: ChosenFile, playedAt: string, signal: AbortSignal) {
    const query = new URLSearchParams({
      name: entry.file.name,
      mode: entry.mode,
      played_at: playedAt,
    });
    if (team) query.set("team", team);
    return new Promise<SendError | "aborted" | null>((resolve) => {
      const xhr = new XMLHttpRequest();
      const abort = () => xhr.abort();
      signal.addEventListener("abort", abort);
      const settle = (result: SendError | "aborted" | null) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      };
      xhr.open("POST", `${PUBLIC_API_PATH}/uploads?${query}`);
      xhr.setRequestHeader("content-type", "application/octet-stream");
      xhr.upload.onprogress = (event) => change(entry.id, { sent: event.loaded });
      xhr.onload = () =>
        settle(xhr.status === 202 ? null : sendError(xhr.status, xhr.responseText));
      xhr.onerror = () => settle("network");
      xhr.onabort = () => settle("aborted");
      xhr.send(entry.file);
    });
  }

  /** One file's turn: held while too many analyses are under way, then sent. */
  async function turn(entry: ChosenFile, playedAt: string, signal: AbortSignal) {
    try {
      const head = new Uint8Array(await entry.file.slice(0, HEAD_BYTES).arrayBuffer());
      if (!startsLikeADemo(entry.file.name, head)) return "not_a_demo";
    } catch {
      return "unread"; // moved, deleted or changed since it was chosen
    }
    while (!signal.aborted) {
      let result: SendError | "aborted" | null = await refusalNow(signal);
      if (signal.aborted) break;
      if (result === null) {
        change(entry.id, { state: "sending", sent: 0 });
        result = await post(entry, playedAt, signal);
      }
      if (result !== "busy") return result;
      change(entry.id, { state: "held" });
      await pause(LOOK_AGAIN_MS, signal);
    }
    return "aborted";
  }

  async function run() {
    const queue = files.filter((f) => f.state === "ready");
    const undated = queue.filter((f) => fromLocalInput(f.date) === null);
    if (undated.length > 0) {
      for (const { id } of undated) change(id, { error: "date" });
      document.getElementById(`${ids}-${undated[0]?.id}-date`)?.focus();
      return;
    }
    const stop = new AbortController();
    stopper.current = stop;
    setRunning(true);
    setEnded(false);
    setRefusals(null);
    setFiles((all) =>
      all.map((f) => (f.state === "ready" ? { ...f, state: "waiting", error: null } : f)),
    );
    // The button pressed goes: the focus moves to where the queue is told.
    status.current?.focus();
    /** Why the files left did not go: `null` when the player stopped. */
    let why: SendError | null = null;
    for (const entry of queue) {
      const result = await turn(entry, fromLocalInput(entry.date) ?? "", stop.signal);
      if (result === null) {
        change(entry.id, { state: "received", sent: entry.file.size });
        remember(entry.mode);
        void refreshWhenUp(router);
        continue;
      }
      if (result === "aborted") break;
      const after = afterError(result);
      if (after === "stop") {
        why = result;
        break;
      }
      const state = after === "refused" ? "refused" : "ready";
      change(entry.id, { state, error: result });
      setRefusals(refusal(entry.file, result, state));
    }
    if (stopper.current === stop) stopper.current = null;
    setFiles((all) =>
      all.map((f) =>
        f.state === "waiting" || f.state === "held" || f.state === "sending"
          ? { ...f, state: "ready", error: why }
          : f,
      ),
    );
    setRunning(false);
    setEnded(true);
    void refreshWhenUp(router);
  }

  function remember(mode: Mode) {
    preferred.current = mode;
    try {
      window.localStorage.setItem(MODE_KEY, mode);
    } catch {
      // Not remembered: fine.
    }
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    add(event.dataTransfer.files);
  };
  const ready = files.filter((f) => f.state === "ready");
  const counts = tally(files);
  const empty = files.length === 0;
  const done = ended && counts.received === 1 && files.length === 1;
  const part = (label: PluralLabel, count: number) =>
    count > 0 ? pluralLabel(label, count, locale) : null;
  const summary = !ended
    ? null
    : done
      ? labels.done
      : [
          `${[
            part(labels.received, counts.received),
            part(labels.refused, counts.refused),
            part(labels.unsent, counts.unsent),
          ]
            .filter(Boolean)
            .join(", ")}.`,
          counts.received > 0 && labels.follow,
          counts.unsent > 0 && labels.again,
        ]
          .filter(Boolean)
          .join(" ");
  // One line for the screen readers: which file is where, then the summary.
  const active = files.find((f) => f.state === "sending" || f.state === "held");
  const said =
    [refusals, active && `${active.file.name}: ${labels.states[active.state]}`]
      .filter(Boolean)
      .join(" ") || null;
  const quota = left === null || disabled ? null : pluralLabel(labels.left, left, locale);
  const over =
    left !== null && ready.length > left && !running && !disabled
      ? labels.over.replace("{chosen}", String(ready.length)).replace("{left}", String(left))
      : null;

  return (
    <div className="flex flex-col gap-3">
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        disabled={disabled || running}
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(event) => {
          if (event.target.files) add(event.target.files);
          event.target.value = "";
        }}
      />
      {/* The drop zone is a convenience: the button inside it does the same with the keyboard. It
       * stays around the files chosen, so more can be dropped. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag and drop has no keyboard role */}
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled && !running) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          "rounded-md",
          empty &&
            "flex flex-col items-center gap-2.5 border-[1.5px] border-dashed border-border bg-background px-4 py-8 text-center",
          dragging && (empty ? "border-foreground bg-muted" : "outline-2 outline-foreground"),
          disabled && empty && "opacity-60",
        )}
      >
        {empty ? (
          <>
            <Upload aria-hidden="true" className="size-6 text-muted-foreground" />
            <p className="font-semibold">{labels.dropTitle}</p>
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{labels.dropHint}</p>
            <Button
              ref={choose}
              id={CHOOSE_FILES}
              type="button"
              variant={secondary ? "outline" : "default"}
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              {labels.choose}
            </Button>
            {quota && <p className="text-xs text-muted-foreground tabular-nums">{quota}</p>}
          </>
        ) : (
          <ul className="overflow-hidden rounded-md border border-border bg-background">
            {files.map((entry) => (
              <UploadFile
                key={entry.id}
                entry={entry}
                name={`${ids}-${entry.id}`}
                locale={locale}
                labels={labels}
                onChange={running ? null : (what) => change(entry.id, what)}
                onRemove={
                  running
                    ? null
                    : () => {
                        setFiles((all) => all.filter((f) => f.id !== entry.id));
                        // Its button goes with it: the focus moves to choosing files.
                        requestAnimationFrame(() => choose.current?.focus());
                      }
                }
              />
            ))}
          </ul>
        )}
      </div>

      {ready.length > 0 && !running && (
        <p className="max-w-prose text-xs text-muted-foreground">
          {ready.some((f) => f.dateFrom === "file") ? labels.dateHint : labels.dateFaceit}
        </p>
      )}
      {over && (
        <p className="rounded-md border border-border border-l-[3px] border-l-loss bg-background px-3 py-2 text-sm">
          {over}
        </p>
      )}

      {!empty && (
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                stopper.current?.abort();
                status.current?.focus();
              }}
            >
              {labels.stop}
            </Button>
          ) : (
            <Button
              ref={choose}
              id={CHOOSE_FILES}
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              {labels.add}
            </Button>
          )}
          {quota && !running && (
            <p className="text-xs text-muted-foreground tabular-nums">{quota}</p>
          )}
          {!running && ready.length > 0 && (
            <Button
              type="button"
              className="ml-auto"
              disabled={disabled}
              onClick={() => void run()}
            >
              {files.length === 1
                ? labels.send
                : pluralLabel(labels.sendMany, ready.length, locale)}
            </Button>
          )}
        </div>
      )}

      <p
        ref={status}
        tabIndex={-1}
        aria-live="polite"
        className={cn(
          "text-sm outline-none",
          summary
            ? "rounded-md border border-l-[3px] border-border bg-background px-3 py-2"
            : "sr-only",
          summary && (counts.received === files.length ? "border-l-win" : "border-l-loss"),
        )}
      >
        {summary ?? said}
      </p>
    </div>
  );
}

/** Waits, or less if the queue is stopped. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = window.setTimeout(end, ms);
    function end() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    }
    signal.addEventListener("abort", end);
  });
}
