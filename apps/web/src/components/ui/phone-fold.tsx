// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useCallback, useId, useState } from "react";
import { useOpenedByLink } from "@/components/ui/fold";
import { PANEL_HEAD, PANEL_TITLE } from "@/components/ui/panel";
import { cn } from "@/lib/cn";

/** Closed on a phone only, and only where a script can open it again. */
const closed = (open: boolean) => !open && "max-sm:[@media(scripting:enabled)]:hidden";

function Toggle({
  open,
  onClick,
  controls,
  children,
}: {
  open: boolean;
  onClick: () => void;
  controls: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onClick}
      className="flex min-h-8 w-full cursor-pointer items-center justify-between gap-3 text-left sm:hidden"
    >
      <span>{children}</span>
      <ChevronDown
        aria-hidden="true"
        className={cn(
          "size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
          open && "rotate-180",
        )}
      />
    </button>
  );
}

/** A panel that a phone keeps closed under its title, on a page too long for it; open everywhere
 * else. A link to its `id` opens it. */
export function PhoneFold({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useOpenedByLink(
    id,
    useCallback(() => setOpen(true), []),
  );
  const body = `${id}-body`;
  return (
    <section id={id} className="scroll-mt-4">
      <div className={PANEL_HEAD}>
        <h2 className={cn(PANEL_TITLE, "max-sm:w-full")}>
          <span className="max-sm:hidden">{title}</span>
          <Toggle open={open} onClick={() => setOpen(!open)} controls={body}>
            {title}
          </Toggle>
        </h2>
      </div>
      <div id={body} className={cn("py-3", closed(open))}>
        {children}
      </div>
    </section>
  );
}

/** A line whose details a phone shows on demand; open everywhere else. */
export function PhoneMore({ line, children }: { line: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div>
      <div className="max-sm:hidden">{line}</div>
      <Toggle open={open} onClick={() => setOpen(!open)} controls={id}>
        {line}
      </Toggle>
      <div id={id} className={cn(closed(open))}>
        {children}
      </div>
    </div>
  );
}
