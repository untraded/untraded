// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";

export type CopyLinkLabels = { link: string; copy: string; copied: string };

/** An address of this site to send to someone, in full, with a button that copies it. */
export function CopyLink({ path, labels }: { path: string; labels: CopyLinkLabels }) {
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState("");
  const id = useId();
  useEffect(() => setOrigin(window.location.origin), []);
  const link = `${origin}${path}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="sr-only">
        {labels.link}
      </label>
      <input
        id={id}
        readOnly
        value={link}
        spellCheck={false}
        translate="no"
        onFocus={(e) => e.currentTarget.select()}
        className="h-9 min-w-0 flex-1 basis-64 rounded-md border border-input bg-card px-2.5 font-mono text-[0.8125rem]"
      />
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          const select = () => {
            setCopied(false);
            const input = document.getElementById(id);
            if (input instanceof HTMLInputElement) input.select();
          };
          // No clipboard outside a secure context (a server on plain http).
          if (!navigator.clipboard) return select();
          navigator.clipboard.writeText(link).then(() => setCopied(true), select);
        }}
      >
        {copied ? (
          <Check data-icon="inline-start" aria-hidden="true" />
        ) : (
          <Copy data-icon="inline-start" aria-hidden="true" />
        )}
        <span aria-live="polite">{copied ? labels.copied : labels.copy}</span>
      </Button>
    </div>
  );
}
