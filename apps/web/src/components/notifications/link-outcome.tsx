// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { CircleCheck, TriangleAlert } from "lucide-react";
import { useEffect, useRef } from "react";

/**
 * How linking Discord went, once Discord sent the player back to the top of the settings: the
 * message takes the focus, which brings it into view and has a screen reader say it. The address
 * then drops `?discord=`, so that a reload does not tell it again.
 */
export function LinkOutcome({ good, text }: { good: boolean; text: string }) {
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    message.current?.focus({ preventScroll: true });
    message.current?.scrollIntoView({ block: "center" });
    window.history.replaceState(null, "", `${window.location.pathname}#notifications`);
  }, []);
  const Icon = good ? CircleCheck : TriangleAlert;
  return (
    <p
      ref={message}
      tabIndex={-1}
      className="flex max-w-prose items-start gap-2 rounded-md border border-border px-3 py-2 text-sm outline-none"
    >
      <Icon
        aria-hidden="true"
        className={good ? "mt-0.5 size-4 shrink-0 text-win" : "mt-0.5 size-4 shrink-0 text-loss"}
      />
      <span>{text}</span>
    </p>
  );
}
