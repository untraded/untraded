// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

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
      {/* Once an extension lets the site start the import, its button goes here, in place of the
          first two steps. */}
    </div>
  );
}
