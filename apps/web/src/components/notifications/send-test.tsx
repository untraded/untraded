// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { sendTest, type TestChannel, type TestResult } from "@/lib/notification-test";

export interface TestLabels {
  send: string;
  sending: string;
  results: Record<TestResult, string>;
}

/** Sends a test message on a channel that is on, and says how it went next to the button. */
export function SendTest({ channel, labels }: { channel: TestChannel; labels: TestLabels }) {
  const router = useRouter();
  const [sending, setSending] = useState(false);
  // In the words of the moment it was sent: “not to this device” must not become “sent” because
  // the devices change on the page.
  const [answer, setAnswer] = useState<{ result: TestResult; text: string } | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const send = async () => {
    setSending(true);
    setAnswer(null);
    const found = await sendTest(channel, () => here.current);
    if (!here.current) return;
    setAnswer({ result: found, text: labels.results[found] });
    setSending(false);
    // The devices' last message, one that is gone, Discord's refusal: the server knows more now.
    // Not when it is out of reach: Next.js would load the whole page again, without the answer. Nor
    // when the channel is off: this row would go, and the answer with it.
    if (found !== "offline" && found !== "off") router.refresh();
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button
        variant="outline"
        size="sm"
        disabled={sending}
        focusableWhenDisabled
        onClick={send}
        className="aria-disabled:opacity-50"
      >
        {sending ? labels.sending : labels.send}
      </Button>
      {/* Always there, so that a screen reader hears the answer arrive. */}
      <p
        role="status"
        className={cn(
          "max-w-prose text-[0.8125rem]",
          answer?.result === "sent" ? "text-muted-foreground" : "text-destructive",
          !answer && "sr-only",
        )}
      >
        {answer?.text}
      </p>
    </div>
  );
}
