// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { FileArchive, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Locale } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { bytes } from "@/lib/format";
import { type ChosenFile, type FileState, MODES, type Mode, type SendError } from "@/lib/upload";

export interface FileLabels {
  remove: string;
  mode: string;
  modes: Record<Mode, string>;
  date: string;
  /** Under the date: where it comes from. */
  dateFrom: Record<"file" | "faceit", string>;
  /** With `{sent}` and `{total}`. */
  progress: string;
  states: Record<FileState, string>;
  /** Why a file waits for an analysis to end. */
  held: string;
  /** A message per error the page can meet; `unknown` stands in for the others. */
  errors: Partial<Record<SendError, string>> & { unknown: string };
}

/**
 * One file of the queue (`UploadForm`): its name and size, its mode and date while they can be
 * changed, then where it is at, with why it was refused or did not go.
 */
export function UploadFile({
  entry,
  name,
  locale,
  labels,
  onChange,
  onRemove,
}: {
  entry: ChosenFile;
  /** Names its fields, unique in the page. */
  name: string;
  locale: Locale;
  labels: FileLabels;
  /** `null` while the queue runs: nothing changes under it. */
  onChange: ((what: Partial<ChosenFile>) => void) | null;
  onRemove: (() => void) | null;
}) {
  const { file, state, error, mode } = entry;
  const open = state === "ready" && onChange !== null;
  const dateError = error === "date";
  const from = entry.dateFrom === "player" ? null : labels.dateFrom[entry.dateFrom];
  const message = error ? (labels.errors[error] ?? labels.errors.unknown) : null;
  return (
    <li className="border-t border-line-soft first:border-t-0">
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot lay its legend out here */}
      <div
        role="group"
        aria-labelledby={`${name}-file`}
        className="flex flex-col gap-3 px-3 py-2.5"
      >
        <div className="flex items-center gap-3">
          <FileArchive aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p
              id={`${name}-file`}
              className="truncate font-mono text-[0.8125rem]"
              title={file.name}
              translate="no"
            >
              {file.name}
            </p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {bytes(file.size, locale)}
              {!open && state !== "refused" && ` · ${labels.modes[mode]}`}
            </p>
          </div>
          {(!open || error) && (
            <p
              className={cn(
                "shrink-0 text-right text-[0.8125rem]",
                state === "refused" || (open && error)
                  ? "font-semibold"
                  : state !== "received" && "text-muted-foreground",
              )}
            >
              {labels.states[state]}
            </p>
          )}
          {onRemove && state !== "received" && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`${labels.remove} (${file.name})`}
              title={labels.remove}
              onClick={onRemove}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>

        {message && (
          <p id={`${name}-error`} className="text-[0.8125rem]">
            {message}
          </p>
        )}
        {state === "held" && (
          <p className="text-[0.8125rem] text-muted-foreground">{labels.held}</p>
        )}

        {open && (
          <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
            <fieldset>
              <legend className="mb-1.5 text-[0.8125rem] font-medium text-muted-foreground">
                {labels.mode}
              </legend>
              <div className="inline-flex overflow-hidden rounded-md border border-border">
                {MODES.map((m) => (
                  <label
                    key={m}
                    className={cn(
                      "flex h-8 cursor-pointer items-center border-l border-border px-3 text-sm first:border-l-0 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring",
                      mode === m && "bg-highlight-soft font-semibold",
                    )}
                  >
                    <input
                      type="radio"
                      name={`${name}-mode`}
                      value={m}
                      checked={mode === m}
                      onChange={() =>
                        // Not a FACEIT match after all: its date no longer holds.
                        onChange(
                          m !== "faceit" && entry.dateFrom === "faceit"
                            ? { mode: m, dateFrom: "file" }
                            : { mode: m },
                        )
                      }
                      className="sr-only"
                    />
                    {labels.modes[m]}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={`${name}-date`}
                className="text-[0.8125rem] font-medium text-muted-foreground"
              >
                {labels.date}
              </label>
              <input
                id={`${name}-date`}
                type="datetime-local"
                autoComplete="off"
                value={entry.date}
                aria-invalid={dateError || undefined}
                aria-describedby={
                  [from && `${name}-from`, dateError && `${name}-error`]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                onChange={(event) =>
                  onChange({
                    date: event.target.value,
                    dateFrom: "player",
                    // A date error is about this field: correcting it clears the error.
                    error: dateError ? null : error,
                  })
                }
                className="h-8 rounded-md border border-input bg-card px-2 text-sm tabular-nums aria-invalid:border-destructive"
              />
              {from && (
                <p id={`${name}-from`} className="text-xs text-muted-foreground">
                  {from}
                </p>
              )}
            </div>
          </div>
        )}

        {state === "sending" && (
          <div className="flex flex-col gap-1.5">
            <div
              role="progressbar"
              aria-labelledby={`${name}-file`}
              aria-valuemin={0}
              aria-valuemax={file.size}
              aria-valuenow={entry.sent}
              className="h-1.5 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full bg-foreground transition-[width] motion-reduce:transition-none"
                style={{ width: `${Math.round((entry.sent / Math.max(file.size, 1)) * 100)}%` }}
              />
            </div>
            <p className="text-xs text-muted-foreground tabular-nums">
              {labels.progress
                .replace("{sent}", bytes(entry.sent, locale))
                .replace("{total}", bytes(file.size, locale))}
            </p>
          </div>
        )}
      </div>
    </li>
  );
}
