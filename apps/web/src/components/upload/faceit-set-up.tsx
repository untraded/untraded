// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ImportWays, type ImportWaysLabels } from "@/components/extension/import-ways";
import { SendLink, type SendLinkLabels } from "@/components/extension/send-link";
import { useBrowser } from "@/components/extension/use-browser";
import { useExtension } from "@/components/extension/use-extension";
import { buttonVariants } from "@/components/ui/button";
import { type Install, isMissing, setUp } from "@/lib/extension";

/**
 * The FACEIT matches of a player who has not linked the extension, on the upload page: setting it
 * up when this browser can have it, or else what works without it, with the form just below.
 */
export function FaceitSetUp({
  install,
  uploadsOff,
  skeleton,
  labels,
}: {
  install: Install;
  uploadsOff: boolean;
  skeleton: ReactNode;
  labels: {
    how: string;
    setUp: string;
    link: string;
    ways: ImportWaysLabels;
    computer: SendLinkLabels;
  };
}) {
  const browser = useBrowser();
  const { found } = useExtension();
  if (!browser) return skeleton;
  const here = typeof found === "object";
  const way = setUp(browser, install);
  if (way.kind === "computer" && !here) {
    return (
      <div className="px-3.5 py-3">
        <SendLink labels={labels.computer} />
      </div>
    );
  }
  if (way.kind === "elsewhere" && !here) {
    // Nothing said about it before the extension had the time to answer.
    if (!isMissing(found, way)) return skeleton;
    return (
      <ImportWays
        browser={browser.name}
        shops={way.shops}
        used={false}
        uploadHref={uploadsOff ? null : "#files"}
        labels={labels.ways}
      />
    );
  }
  return (
    <div className="flex flex-col items-start gap-2.5 px-3.5 py-3">
      <p className="max-w-prose text-sm text-muted-foreground">{labels.how}</p>
      <Link href="/welcome?play=faceit" className={buttonVariants()}>
        {here ? labels.link : labels.setUp}
      </Link>
    </div>
  );
}
