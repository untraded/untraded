// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import type { Params } from "@/lib/team-rounds";
import { useAddress } from "./use-address";

/**
 * A link to the same page with parts of its address changed (`params`). `href` is the whole address,
 * for a new tab or without script; a plain click only asks for the parts, so that it adds to what
 * was asked for just before (`useAddress`). The page stays where it is, unless `scroll`.
 */
export function AddressLink({
  params,
  scroll = false,
  ...link
}: Omit<ComponentProps<typeof Link>, "onNavigate" | "scroll"> & {
  params: Params;
  scroll?: boolean;
}) {
  const { ask } = useAddress();
  return (
    <Link
      {...link}
      scroll={scroll}
      // Not called for a click the browser handles itself: another button, or with a key held.
      onNavigate={(event) => {
        event.preventDefault();
        ask(params, { push: true, scroll });
      }}
    />
  );
}
