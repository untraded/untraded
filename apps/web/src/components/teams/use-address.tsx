// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  use,
  useLayoutEffect,
  useMemo,
  useRef,
  useTransition,
} from "react";
import { type Asked, askNext, type Params } from "@/lib/team-rounds";

interface Address {
  /** An address was asked for, and its page is not there yet. */
  pending: boolean;
  ask: (
    params: Params,
    options?: {
      /** Leaves the page shown in the history. */
      push?: boolean;
      /** Goes back to the top of the page. */
      scroll?: boolean;
      /** Runs within the transition. */
      meanwhile?: () => void;
    },
  ) => void;
}

const AddressContext = createContext<Address | null>(null);

/**
 * Changes parts of the page's address, one value or none by name, and the page with it. The
 * filters, the radar and the links around them all write there: on a slow network one may ask while
 * the page another asked for is still on its way, which gives up on it. So each starts from the
 * address last asked for, not from the one shown, and none loses another's choice (`askNext`).
 * Held here, around them all: one of them may go away before the page it asked for is there.
 */
export function AddressProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  /** The address asked for, until its page is there or is given up. */
  const asked = useRef<Asked | null>(null);
  // With the page, not after it: a click in between would ask before this.
  useLayoutEffect(() => {
    if (!pending) asked.current = null;
  }, [pending]);
  const address = useMemo<Address>(
    () => ({
      pending,
      ask(params, { push = false, scroll = false, meanwhile } = {}) {
        const { pathname, search } = window.location;
        const next = askNext(asked.current, `${pathname}${search}`, params, push);
        asked.current = next;
        startTransition(() => {
          meanwhile?.();
          router[next.push ? "push" : "replace"](next.href, { scroll });
        });
      },
    }),
    [pending, router],
  );
  return <AddressContext value={address}>{children}</AddressContext>;
}

export function useAddress(): Address {
  const address = use(AddressContext);
  if (!address) throw new Error("useAddress needs an AddressProvider around it");
  return address;
}
