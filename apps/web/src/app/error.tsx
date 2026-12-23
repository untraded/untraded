// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { SiteDown, useBrowserLook } from "@/components/site-down";

/** A page that failed, inside the site's frame. Nothing of the error is shown: it stays in the server's
 * log, or in the browser's console when it was born there. */
export default function PageError() {
  return <SiteDown page locale={useBrowserLook().locale} />;
}
