// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { usePathname } from "next/navigation";
import { useRef } from "react";
import { lazyModule } from "@/lib/lazy";
import { useLazyPopup } from "./lazy-popup";
import { MORE_TRIGGER_CLASS, MoreTriggerFace } from "./more-trigger";
import { isUnder, SECTIONS } from "./nav";

export interface MoreSheetProps {
  /** `admin` is null for players who are not admins: no entry then. */
  labels: {
    more: string;
    settings: string;
    /** The player's own pages: null in a team's space, whose sheet leaves them out. */
    progress: string | null;
    /** The player's habits: null in a team's space too. */
    habits: string | null;
    /** In a team's space: its stats (`statsHref`), for members who read its matches. */
    stats?: string | null;
    /** In a team's space: its rounds (`roundsHref`), for members who read its matches. */
    rounds?: string | null;
    /** In a team's space: its own upload page (`uploadHref`), for members who may send. */
    upload: string | null;
    /** In a team's space: its review page (`reviewHref`), for members who read its matches. */
    review: string | null;
    /** In a team's space: its stratbook (`stratbookHref`), for members who read its matches. */
    stratbook: string | null;
    formulas: string;
    admin: string | null;
    /** "Install the app": shown only where the browser can (`components/pwa`). */
    install: string;
    signOut: string;
  };
  /** Where the upload entry goes, when not the player's own upload page (a team's). */
  uploadHref?: string;
  /** Where the stats entry goes (a team's). */
  statsHref?: string;
  /** Where the rounds entry goes (a team's). */
  roundsHref?: string;
  /** Where the review entry goes (a team's review page). */
  reviewHref?: string;
  /** Where the stratbook entry goes (a team's stratbook). */
  stratbookHref?: string;
}

/** Whether the current page is one of the panel's own: its tab is then marked, as no other is. */
export function useHoldsPage({ labels, ...to }: MoreSheetProps): boolean {
  return isUnder(usePathname(), [
    labels.habits && SECTIONS.habits.href,
    labels.progress && SECTIONS.progress.href,
    labels.stats && to.statsHref,
    labels.rounds && to.roundsHref,
    labels.review && to.reviewHref,
    labels.stratbook && to.stratbookHref,
    labels.upload && (to.uploadHref ?? SECTIONS.upload.href),
    SECTIONS.formulas.href,
    SECTIONS.settings.href,
    labels.admin && SECTIONS.admin.href,
  ]);
}

const popup = lazyModule(() => import("./more-sheet-popup").then((m) => m.MoreSheetPopup));

/** The phone's fourth tab: a panel with what does not fit in the tab bar. The panel's code loads
 * on first use. */
export function MoreSheet(props: MoreSheetProps) {
  const standIn = useRef<HTMLButtonElement>(null);
  const { Component, start, preload, open } = useLazyPopup(popup, standIn);
  const current = useHoldsPage(props);
  if (Component) return <Component {...props} {...start} current={current} />;
  return (
    <button
      ref={standIn}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={false}
      aria-current={current || undefined}
      className={MORE_TRIGGER_CLASS}
      onPointerEnter={preload}
      onFocus={preload}
      onClick={open}
    >
      <MoreTriggerFace label={props.labels.more} />
    </button>
  );
}
