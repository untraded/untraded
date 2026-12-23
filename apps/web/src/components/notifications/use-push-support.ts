// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useSyncExternalStore } from "react";
import { type PushSupport, readPushSupport, subscribePushSupport } from "@/lib/push";

const onServer = (): PushSupport => "unknown";

/** Whether this browser can receive the notifications: `unknown` until hydrated, read again when
 * the player comes back to the page. */
export function usePushSupport(): PushSupport {
  return useSyncExternalStore(subscribePushSupport, readPushSupport, onServer);
}
