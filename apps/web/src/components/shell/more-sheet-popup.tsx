// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Download, LogOut } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { useCanInstall } from "@/components/pwa/use-install";
import { leave } from "@/components/sign-out";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { install } from "@/lib/install";
import type { LazyStart } from "./lazy-popup";
import type { MoreSheetProps } from "./more-sheet";
import { MORE_TRIGGER_CLASS, MoreTriggerFace } from "./more-trigger";
import { SECTIONS } from "./nav";

/** The "More" panel itself, loaded by `MoreSheet` on first use. */
export function MoreSheetPopup({
  labels,
  uploadHref,
  statsHref,
  roundsHref,
  reviewHref,
  stratbookHref,
  defaultOpen,
  focusTrigger,
  current,
}: MoreSheetProps &
  LazyStart & {
    /** The current page is one of the panel's. */
    current: boolean;
  }) {
  const [open, setOpen] = useState(defaultOpen);
  const [, startTransition] = useTransition();
  const canInstall = useCanInstall();
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusTrigger) trigger.current?.focus();
  }, [focusTrigger]);
  const Settings = SECTIONS.settings.icon;
  const Admin = SECTIONS.admin.icon;
  const Formulas = SECTIONS.formulas.icon;
  const Send = SECTIONS.upload.icon;
  const Trend = SECTIONS.progress.icon;
  const Habits = SECTIONS.habits.icon;
  const Stats = SECTIONS.stats.icon;
  const Rounds = SECTIONS.rounds.icon;
  const Review = SECTIONS.review.icon;
  const Stratbook = SECTIONS.stratbook.icon;
  const row =
    "flex h-11 w-full items-center gap-3 px-3 text-[0.9375rem] font-medium hover:bg-muted [&_svg]:size-[18px] [&_svg]:text-muted-foreground";
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        ref={trigger}
        aria-current={current || undefined}
        className={MORE_TRIGGER_CLASS}
      >
        <MoreTriggerFace label={labels.more} />
      </SheetTrigger>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="gap-0 px-3 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <SheetTitle className="sr-only">{labels.more}</SheetTitle>
        {labels.habits && (
          <Link href={SECTIONS.habits.href} className={row} onClick={() => setOpen(false)}>
            <Habits aria-hidden="true" />
            {labels.habits}
          </Link>
        )}
        {labels.progress && (
          <Link href={SECTIONS.progress.href} className={row} onClick={() => setOpen(false)}>
            <Trend aria-hidden="true" />
            {labels.progress}
          </Link>
        )}
        {labels.stats && statsHref && (
          <Link href={statsHref} className={row} onClick={() => setOpen(false)}>
            <Stats aria-hidden="true" />
            {labels.stats}
          </Link>
        )}
        {labels.rounds && roundsHref && (
          <Link href={roundsHref} className={row} onClick={() => setOpen(false)}>
            <Rounds aria-hidden="true" />
            {labels.rounds}
          </Link>
        )}
        {labels.review && reviewHref && (
          <Link href={reviewHref} className={row} onClick={() => setOpen(false)}>
            <Review aria-hidden="true" />
            {labels.review}
          </Link>
        )}
        {labels.stratbook && stratbookHref && (
          <Link href={stratbookHref} className={row} onClick={() => setOpen(false)}>
            <Stratbook aria-hidden="true" />
            {labels.stratbook}
          </Link>
        )}
        {labels.upload && (
          <Link
            href={uploadHref ?? SECTIONS.upload.href}
            className={row}
            onClick={() => setOpen(false)}
          >
            <Send aria-hidden="true" />
            {labels.upload}
          </Link>
        )}
        <div aria-hidden="true" className="mx-3 my-1.5 border-t border-border" />
        <Link href={SECTIONS.formulas.href} className={row} onClick={() => setOpen(false)}>
          <Formulas aria-hidden="true" />
          {labels.formulas}
        </Link>
        <Link href={SECTIONS.settings.href} className={row} onClick={() => setOpen(false)}>
          <Settings aria-hidden="true" />
          {labels.settings}
        </Link>
        {labels.admin && (
          <Link href={SECTIONS.admin.href} className={row} onClick={() => setOpen(false)}>
            <Admin aria-hidden="true" />
            {labels.admin}
          </Link>
        )}
        {canInstall && (
          <button
            type="button"
            className={row}
            onClick={() => {
              setOpen(false);
              void install({ afterClose: true });
            }}
          >
            <Download aria-hidden="true" />
            {labels.install}
          </button>
        )}
        <button type="button" className={row} onClick={() => startTransition(leave)}>
          <LogOut aria-hidden="true" />
          {labels.signOut}
        </button>
      </SheetContent>
    </Sheet>
  );
}
