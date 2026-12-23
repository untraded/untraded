// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { choosePlay } from "@/app/actions";
import { Button } from "@/components/ui/button";

/** Leaves the first steps for the home page, which will not send the player back here. */
export function StartLater({ children }: { children: ReactNode }) {
  return (
    <form action={choosePlay}>
      <Button type="submit" name="play" value="later" variant="link" className="px-0">
        {children}
      </Button>
    </form>
  );
}
