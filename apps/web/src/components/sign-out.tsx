// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { LogOut } from "lucide-react";
import { useFormStatus } from "react-dom";
import { signOut } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { sameVisit } from "@/lib/count-visit";
import { forgetDevice } from "@/lib/push";

/** Signs the player out and takes this browser off their notifications: the reports of the player
 * who left do not show up on a shared computer. Every sign-out of the site goes through here. */
export async function leave() {
  sameVisit();
  await signOut(forgetDevice());
}

export function SignOutForm({ label }: { label: string }) {
  return (
    <form action={leave}>
      <Submit label={label} />
    </form>
  );
}

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant="outline"
      disabled={pending}
      focusableWhenDisabled
      className="aria-disabled:opacity-50"
    >
      <LogOut data-icon="inline-start" aria-hidden="true" />
      {label}
    </Button>
  );
}
