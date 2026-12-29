// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { LazyStart } from "./lazy-popup";
import { useCurrentSpace } from "./space";
import type { SpaceMenuProps } from "./space-menu";
import { SPACE_BAR_CLASS, SpaceBadge, SpaceBarFace } from "./space-trigger";

/** The phone's workspace sheet itself, loaded by `SpaceSheet` on first use. */
export function SpaceSheetPopup({
  spaces,
  title,
  defaultOpen,
  focusTrigger,
}: SpaceMenuProps & LazyStart) {
  const [open, setOpen] = useState(defaultOpen);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusTrigger) trigger.current?.focus();
  }, [focusTrigger]);
  const current = useCurrentSpace(spaces);
  if (!current) return null;
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger ref={trigger} aria-label={current.label} className={SPACE_BAR_CLASS}>
        <SpaceBarFace space={current} />
      </SheetTrigger>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="gap-1 px-3 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <SheetTitle className="px-2.5 pb-2">{title}</SheetTitle>
        {spaces.map((space) => {
          const here = space.key === current.key;
          return (
            <Link
              key={space.key}
              href={space.href}
              aria-current={here ? "true" : undefined}
              onClick={() => setOpen(false)}
              className="flex min-h-13 items-center gap-3 px-2.5 text-[0.9375rem] hover:bg-muted aria-[current=true]:bg-highlight-soft aria-[current=true]:font-semibold aria-[current=true]:shadow-[inset_3px_0_0_var(--highlight)]"
            >
              <SpaceBadge space={space} className="size-8 text-xs" />
              <span className="min-w-0 flex-1 truncate">{space.menuName}</span>
              {space.role && (
                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                  {space.role}
                </span>
              )}
              <Check
                aria-hidden="true"
                className={here ? "size-[18px] shrink-0 text-highlight" : "invisible size-[18px]"}
              />
            </Link>
          );
        })}
      </SheetContent>
    </Sheet>
  );
}
