// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { type ReactNode, useEffect, useRef } from "react";

/**
 * A setting's title that takes the focus when a change took away the button that had it (the
 * account unlinked: "Unlink" is gone), and is then read out with the new state.
 */
export function KeptHeading({
  state,
  describedBy,
  children,
}: {
  state: boolean;
  describedBy: string;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(state);
  useEffect(() => {
    if (shown.current === state) return;
    shown.current = state;
    if (document.activeElement === document.body) heading.current?.focus();
  }, [state]);
  return (
    <h3
      ref={heading}
      tabIndex={-1}
      aria-describedby={describedBy}
      className="text-sm font-semibold outline-none"
    >
      {children}
    </h3>
  );
}
