// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import type { StartState } from "@/components/extension/use-start-import";
import { Button } from "@/components/ui/button";
import type { Browser } from "@/lib/browser";

export interface ImportStepsLabels {
  computer: string;
  chromium: string;
  firefox: string;
  start: string;
  watch: string;
}

/**
 * Starting the import, over the list of matches: the extension opened from its icon, which hides
 * in a menu each browser names its own way, the import started there, then a "Watch demo" on each
 * page. On a phone, first that it happens on a computer.
 */
export function ImportSteps({
  browser,
  labels,
}: {
  browser: Browser | null;
  labels: ImportStepsLabels;
}) {
  const steps = [
    browser?.family === "firefox" ? labels.firefox : labels.chromium,
    labels.start,
    labels.watch,
  ];
  return (
    <div className="flex flex-col items-start gap-2">
      {browser?.mobile && <p className="text-sm font-semibold">{labels.computer}</p>}
      <ol className="flex max-w-prose list-decimal flex-col gap-1.5 pl-5 text-sm marker:font-semibold marker:tabular-nums">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  );
}

export interface StartImportLabels {
  /** What pressing the button does, and what is left to the player. */
  next: string;
  /** Beyond the matches taken at a time. */
  recent: string;
  /** In their place while the server takes no match: what the button is still for. */
  shows: string;
  button: string;
  /** Beside it: the account the matches go to. */
  account: string;
  working: string;
  started: string;
  /** Back on the page once matches came: how to go on. */
  resume: string;
  unlinked: string;
  link: string;
  private: string;
  soon: string;
  stale: string;
  /** Leads to the steps below. */
  failed: string;
  /** The same without them: they are not shown while the server takes no match. */
  failedAlone: string;
}

/** Starting the import from the page, with an extension that lets it: one button, in place of the
 * way to the extension's icon. `problem`: why it did not start, in words. `refused`: the list says
 * why a match would be refused now. The button stays, as an import may be going on: it leads to it. */
export function StartImport({
  state,
  resume,
  variant,
  begin,
  more,
  refused,
  problem,
  labels,
}: {
  state: StartState;
  resume: boolean;
  variant: "default" | "outline";
  begin: () => void;
  /** There are more matches than one import takes. */
  more: boolean;
  refused: boolean;
  problem: string | null;
  labels: StartImportLabels;
}) {
  const starting = state === "starting";
  const started = state === "started" && !refused; // no "Watch demo" to click for now
  const failed = typeof state === "object" && state.kind === "failed";
  const why = failed && refused ? labels.failedAlone : problem;
  const said = starting
    ? labels.working
    : started
      ? labels.started
      : (why ?? (resume && !refused ? labels.resume : null));
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p className="max-w-prose text-sm">
        {refused ? labels.shows : labels.next} {!refused && more && labels.recent}
      </p>
      <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1.5">
        <Button
          type="button"
          variant={refused ? "outline" : variant}
          aria-disabled={starting}
          className="aria-disabled:opacity-50"
          onClick={begin}
        >
          {labels.button}
        </Button>
        <p className="min-w-0 text-[0.8125rem] break-words text-muted-foreground">
          {labels.account}
        </p>
      </div>
      <div role="status" className="text-sm">
        {said && (
          <p className="max-w-prose">
            {said}{" "}
            {typeof state === "object" && state.kind === "unlinked" && (
              <Link href="/settings#extension" className="text-link underline underline-offset-3">
                {labels.link}
              </Link>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
