// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect } from "react";
import { countLanding } from "@/lib/count-visit";

/**
 * Says once per page load that the landing page was shown, for the admin's total of the day
 * (`POST /signup/landing`): an empty request, sent by the browser when it has nothing better to do.
 * It sends nothing about the visitor and leaves nothing with them. Rendered only on an instance that
 * counts (`UNTRADED_SIGNUP_COUNTS`).
 */
export function CountVisit() {
  useEffect(() => countLanding(document, navigator), []);
  return null;
}
