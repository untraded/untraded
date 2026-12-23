// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

/** The moment's `demo_gototick` command as one small button that copies it, for who has the demo
 * open in CS2. */
export function CopyTick({
  command,
  labels,
  className,
}: {
  command: string;
  labels: { copy: string; copied: string };
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <span className={className}>
      <Button
        variant="outline"
        size="sm"
        aria-label={labels.copy}
        title={labels.copy}
        className="font-mono text-xs"
        onClick={() => {
          navigator.clipboard.writeText(command).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        <span translate="no">{command}</span>
      </Button>
      <span role="status" className="sr-only">
        {copied ? labels.copied : ""}
      </span>
    </span>
  );
}
