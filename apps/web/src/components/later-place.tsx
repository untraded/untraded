// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import {
  type ReactNode,
  Suspense,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { watchAnchors } from "@/lib/anchors";

const never = () => () => {};

/**
 * The place of what comes after the first screen (`Later`). In a document, a boundary of its own,
 * whose place is kept as tall as the window meanwhile: nothing after it may be on screen, or it
 * would move. After a move inside the site, none: React would hold it back 300 ms.
 *
 * Settled when it mounts: a refresh of the page (a vote, a match that arrives) must find the same
 * tree, or everything below would start afresh, its folds closed.
 */
export function LaterPlace({ children }: { children: ReactNode }) {
  // True on the server and while the document comes to life, false when a script mounts it.
  const sent = useSyncExternalStore(
    never,
    () => false,
    () => true,
  );
  const [apart] = useState(sent);
  useEffect(watchAnchors, []);
  // The same element while the children are the same: `sent` turns false right after the document
  // came to life, and a boundary given new props while its content is on its way is drawn again.
  return useMemo(
    () =>
      apart ? (
        <Suspense fallback={<div aria-hidden="true" className="h-dvh" />}>{children}</Suspense>
      ) : (
        children
      ),
    [apart, children],
  );
}
