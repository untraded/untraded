// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRef } from "react";
import { lazyModule } from "@/lib/lazy";
import { useLazyPopup } from "./lazy-popup";
import { MORE_TRIGGER_CLASS, MoreTriggerFace } from "./more-trigger";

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

const popup = lazyModule(() => import("./more-sheet-popup").then((m) => m.MoreSheetPopup));

/** The phone's fourth tab: a panel with what does not fit in the tab bar. The panel's code loads
 * on first use. */
export function MoreSheet(props: MoreSheetProps) {
  const standIn = useRef<HTMLButtonElement>(null);
  const { Component, start, preload, open } = useLazyPopup(popup, standIn);
  if (Component) return <Component {...props} {...start} />;
  return (
    <button
      ref={standIn}
      type="button"
      aria-haspopup="dialog"
      aria-expanded={false}
      className={MORE_TRIGGER_CLASS}
      onPointerEnter={preload}
      onFocus={preload}
      onClick={open}
    >
      <MoreTriggerFace label={props.labels.more} />
    </button>
  );
}
