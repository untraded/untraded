// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Ellipsis } from "lucide-react";
import { TAB, TAB_BAR } from "./nav";

/** The "More" tab's look, shared by the stand-in and the real sheet trigger so that swapping one
 * for the other changes nothing on screen. */
export const MORE_TRIGGER_CLASS = `${TAB} ${TAB_BAR} aria-expanded:text-chrome-foreground`;

export function MoreTriggerFace({ label }: { label: string }) {
  return (
    <>
      <Ellipsis aria-hidden="true" className="size-5 group-aria-[current]/tab:text-highlight" />
      {label}
    </>
  );
}
