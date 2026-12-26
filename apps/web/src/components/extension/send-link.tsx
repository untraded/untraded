// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Monitor } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useStepsAddress } from "@/components/extension/use-browser";
import { Button } from "@/components/ui/button";

export interface SendLinkLabels {
  title: string;
  lead: string;
  share: string;
  copy: string;
  copied: string;
  byHand: string;
}

const never = () => () => {};
const canShare = () => typeof navigator.share === "function";
// Nearly every phone shares: the server renders the button they will have.
const likely = () => true;

/**
 * On a phone, which does not run the extension: what waits on the computer, and the way there. The
 * link goes through the phone's own share sheet, to wherever the player reads it on the computer,
 * or is copied; the address is there to type. Nothing goes through our server.
 */
export function SendLink({ labels }: { labels: SendLinkLabels }) {
  const address = useStepsAddress();
  const shares = useSyncExternalStore(never, canShare, likely);
  const [outcome, setOutcome] = useState<"copied" | "byHand" | null>(null);

  async function copy() {
    try {
      // No clipboard outside a secure context (a server on plain http).
      await navigator.clipboard.writeText(address);
      setOutcome("copied");
    } catch {
      setOutcome("byHand");
    }
  }

  async function share() {
    try {
      await navigator.share({ title: "Untraded", url: address });
    } catch (error) {
      // Closed by the player: nothing to say. Refused by the browser: the address, copied.
      if (!(error instanceof DOMException && error.name === "AbortError")) await copy();
    }
  }

  return (
    <div className="flex items-start gap-3">
      <Monitor aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col items-start gap-3">
        <p className="max-w-prose text-[0.9375rem]">{labels.lead}</p>
        <div className="flex flex-wrap gap-2">
          {shares && (
            <Button type="button" onClick={() => void share()}>
              {labels.share}
            </Button>
          )}
          <Button
            type="button"
            variant={shares ? "outline" : "default"}
            onClick={() => void copy()}
          >
            {labels.copy}
          </Button>
        </div>
        {/* Always there, so that a change in it is read out. */}
        <p aria-live="polite" className={outcome ? "text-sm" : "sr-only"}>
          {outcome && labels[outcome]}
        </p>
        <p className="min-h-5 text-[0.8125rem] break-all text-muted-foreground select-all">
          {address}
        </p>
      </div>
    </div>
  );
}
