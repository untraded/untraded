// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";

/** Asks the server for the page again; kept in place and busy meanwhile, so the focus stays. */
export function RefreshButton({ label }: { label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      aria-busy={pending}
      aria-disabled={pending}
      className="aria-disabled:opacity-50"
      onClick={() => {
        if (!pending) start(() => router.refresh());
      }}
    >
      {label}
    </Button>
  );
}
