// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * A value to copy. When the browser gives no clipboard, the field is selected and the player copies
 * it with the keyboard. A `secret` one stays hidden until asked for (a stream, a shared screen),
 * then too: what is copied is the value, not the dots.
 */
export function CopyField({
  label,
  value,
  copy,
  copied,
  byHand,
  secret,
}: {
  label: string;
  value: string;
  copy: string;
  copied: string;
  /** The copy failed: the field is selected, the keyboard does it. */
  byHand: string;
  secret?: { show: string; hide: string };
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [outcome, setOutcome] = useState<"copied" | "byHand" | null>(null);
  const [hidden, setHidden] = useState(secret !== undefined);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[0.8125rem] font-medium">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={input}
          id={id}
          readOnly
          value={hidden ? "•".repeat(24) : value}
          autoComplete="off"
          spellCheck={false}
          translate="no"
          onFocus={(event) => event.currentTarget.select()}
          onCopy={(event) => {
            // The value itself, whatever shows.
            event.preventDefault();
            event.clipboardData.setData("text/plain", value);
            setOutcome("copied");
          }}
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-2.5 font-mono text-[0.8125rem]"
        />
        {secret && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={hidden ? secret.show : secret.hide}
            title={hidden ? secret.show : secret.hide}
            onClick={() => setHidden(!hidden)}
          >
            {hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={copy}
          title={copy}
          onClick={() => {
            const select = () => {
              setOutcome("byHand");
              // The dots stay: `onCopy` gives the value whatever shows.
              input.current?.focus();
              input.current?.select();
            };
            // No clipboard outside a secure context (a server on plain http).
            if (!navigator.clipboard) return select();
            navigator.clipboard.writeText(value).then(() => setOutcome("copied"), select);
          }}
        >
          {outcome === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </div>
      <p
        aria-live="polite"
        className={outcome === "byHand" ? "text-[0.8125rem] text-muted-foreground" : "sr-only"}
      >
        {outcome === "copied" ? copied : outcome === "byHand" ? byHand : ""}
      </p>
    </div>
  );
}
