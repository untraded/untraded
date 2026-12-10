// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Film, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { attachLineupClip } from "@/app/teams/stratbook-actions";
import { Button } from "@/components/ui/button";
import type { Locale } from "@/i18n/locale";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { bytes } from "@/lib/format";
import {
  CLIP_ACCEPT,
  type ClipSendError,
  clipKind,
  clipSendError,
  type LineupError,
} from "@/lib/stratbook";

export interface ClipUploadLabels {
  /** The button that opens the file picker: "Add a clip" or "Replace the clip". */
  choose: string;
  /** Under the button: the formats and limits, and what replacing does. */
  hint: string;
  file: string;
  send: string;
  cancel: string;
  forget: string;
  /** With `{sent}` and `{total}`. */
  progress: string;
  attaching: string;
  sent: string;
  aborted: string;
  /** Why the clip was not sent. */
  errors: Record<ClipSendError, string>;
  /** Why the lineup (or the strat, the exec) could not take the clip once received. */
  lineupErrors: Record<LineupError, string> | (Record<string, string> & { failed: string });
}

type Phase =
  | { kind: "idle" }
  | { kind: "chosen"; file: File }
  | { kind: "sending"; file: File; sent: number }
  | { kind: "attaching"; file: File }
  | { kind: "done" }
  | { kind: "aborted"; file: File }
  | { kind: "error"; file: File | null; message: string };

/** A video's length in seconds as the browser reads it, `null` when it cannot: the server then
 * decides. Nothing is shown or kept: the file is only opened for its metadata. */
function durationOf(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let settled = false;
    const settle = (seconds: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
      resolve(seconds);
    };
    const timer = window.setTimeout(() => settle(null), 4000);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => settle(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => settle(null);
    video.src = url;
  });
}

/**
 * Sending a lineup's clip, or the one that replaces it: the file is checked in the browser (MP4
 * or WebM by its first bytes, its size, its length when the browser can read it), sent as the raw
 * body of `POST /api/teams/{slug}/clips` with a progress bar (`XMLHttpRequest`, since `fetch`
 * reports no upload progress), then given to the lineup. The API checks everything again. A
 * refusal known before sending (`closed`: no clip store here, a quota) is said in place of the
 * button, and the rest of the lineup works without.
 */
export function ClipUpload({
  slug,
  map,
  lineupId,
  title,
  attach,
  maxBytes,
  maxSeconds,
  closed,
  locale,
  labels,
}: {
  slug: string;
  map: string;
  lineupId: string;
  /** The lineup's title, which names the clip in the team's clips. */
  title: string;
  /** Gives the clip received to another element than a lineup (a strat, an exec): a server
   * action that answers the refusal's code, or `null`. */
  attach?: (clipId: string) => Promise<string | null>;
  maxBytes: number;
  maxSeconds: number;
  /** Why sending is closed now, already worded; `null` when it is open. */
  closed: string | null;
  locale: Locale;
  labels: ClipUploadLabels;
}) {
  const router = useRouter();
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<XMLHttpRequest | null>(null);
  /** The file being checked: a check that ends for an earlier file is dropped. */
  const picked = useRef<File | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  useEffect(() => () => request.current?.abort(), []);

  async function pick(file: File | undefined) {
    picked.current = file ?? null;
    if (!file || closed) return;
    const refuse = (error: ClipSendError) =>
      setPhase({ kind: "error", file: null, message: labels.errors[error] });
    if (file.size > maxBytes) return refuse("too_large");
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (picked.current !== file) return;
    if (!clipKind(head)) return refuse("not_a_video");
    const seconds = await durationOf(file);
    if (picked.current !== file) return;
    if (seconds !== null && seconds > maxSeconds) return refuse("too_long");
    setPhase({ kind: "chosen", file });
  }

  function send(file: File) {
    const xhr = new XMLHttpRequest();
    request.current = xhr;
    const query = new URLSearchParams({ title });
    xhr.open("POST", `${PUBLIC_API_PATH}/teams/${encodeURIComponent(slug)}/clips?${query}`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (event) => setPhase({ kind: "sending", file, sent: event.loaded });
    xhr.onload = () => {
      request.current = null;
      let clipId: unknown = null;
      try {
        clipId = (JSON.parse(xhr.responseText) as { clip_id?: unknown }).clip_id;
      } catch {
        clipId = null;
      }
      if (xhr.status !== 202 || typeof clipId !== "string") {
        const error = xhr.status === 202 ? "unknown" : clipSendError(xhr.status, xhr.responseText);
        return setPhase({ kind: "error", file, message: labels.errors[error] });
      }
      setPhase({ kind: "attaching", file });
      const attached: Promise<string | null> = attach
        ? attach(clipId)
        : attachLineupClip(slug, map, lineupId, clipId);
      attached.then(
        (error) => {
          if (error) {
            const messages: Record<string, string> = labels.lineupErrors;
            const message = Object.hasOwn(messages, error)
              ? (messages[error] ?? labels.lineupErrors.failed)
              : labels.lineupErrors.failed;
            return setPhase({ kind: "error", file, message });
          }
          setPhase({ kind: "done" });
          router.refresh();
        },
        () => setPhase({ kind: "error", file, message: labels.lineupErrors.failed }),
      );
    };
    xhr.onerror = () => {
      request.current = null;
      setPhase({ kind: "error", file, message: labels.errors.network });
    };
    xhr.onabort = () => {
      request.current = null;
      setPhase({ kind: "aborted", file });
    };
    setPhase({ kind: "sending", file, sent: 0 });
    xhr.send(file);
  }

  const file = "file" in phase ? phase.file : null;
  const sending = phase.kind === "sending";
  const busy = sending || phase.kind === "attaching";
  const messageId = `${ids}-message`;
  const message =
    phase.kind === "error"
      ? phase.message
      : phase.kind === "done"
        ? labels.sent
        : phase.kind === "aborted"
          ? labels.aborted
          : phase.kind === "attaching"
            ? labels.attaching
            : null;

  if (closed) return <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{closed}</p>;

  return (
    <div className="flex flex-col gap-2.5">
      <input
        ref={input}
        type="file"
        accept={CLIP_ACCEPT}
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        onChange={(event) => {
          void pick(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {!file && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-describedby={`${ids}-hint ${messageId}`}
            onClick={() => input.current?.click()}
          >
            <Film aria-hidden="true" />
            {labels.choose}
          </Button>
          <p id={`${ids}-hint`} className="max-w-prose text-xs text-muted-foreground">
            {labels.hint}
          </p>
        </div>
      )}
      {file && (
        <div className="flex flex-col gap-2.5 rounded-md border border-border bg-background px-3 py-2.5">
          <div className="flex items-center gap-3">
            <Film aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="sr-only">{labels.file}</p>
              <p className="truncate font-mono text-[0.8125rem]" translate="no">
                {file.name}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {bytes(file.size, locale)}
              </p>
            </div>
            {!busy && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={labels.forget}
                title={labels.forget}
                onClick={() => {
                  picked.current = null;
                  setPhase({ kind: "idle" });
                }}
              >
                <X aria-hidden="true" />
              </Button>
            )}
          </div>
          {sending && (
            <div className="flex flex-col gap-1.5">
              <div
                role="progressbar"
                aria-label={labels.file}
                aria-valuemin={0}
                aria-valuemax={file.size}
                aria-valuenow={phase.sent}
                className="h-1.5 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full bg-foreground transition-[width] motion-reduce:transition-none"
                  style={{ width: `${Math.round((phase.sent / Math.max(file.size, 1)) * 100)}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                {labels.progress
                  .replace("{sent}", bytes(phase.sent, locale))
                  .replace("{total}", bytes(file.size, locale))}
              </p>
            </div>
          )}
          <div className="flex justify-end gap-2">
            {sending ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => request.current?.abort()}
              >
                {labels.cancel}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                aria-describedby={messageId}
                onClick={() => send(file)}
              >
                {labels.send}
              </Button>
            )}
          </div>
        </div>
      )}
      <p
        id={messageId}
        aria-live="polite"
        className={cn(
          "text-sm",
          phase.kind === "error" &&
            "rounded-md border border-border border-l-[3px] border-l-loss bg-background px-3 py-2",
          phase.kind === "done" &&
            "rounded-md border border-border border-l-[3px] border-l-win bg-background px-3 py-2",
          !message && "sr-only",
        )}
      >
        {message}
      </p>
    </div>
  );
}
