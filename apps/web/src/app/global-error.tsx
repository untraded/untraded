// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { LogoHorizontal } from "@/components/brand/logo";
import { SiteDown, useBrowserLook } from "@/components/site-down";
import { cn } from "@/lib/cn";
import { geologica, plexMono, plexSans } from "./fonts";
import "./globals.css";

/**
 * The frame itself failed: the layout asks the API who is signed in, so this is what an update or
 * an outage of the API shows. It replaces the whole document, and asks the server for nothing.
 */
export default function GlobalError() {
  const { locale, theme } = useBrowserLook();
  return (
    <html
      lang={locale}
      data-theme={theme === "system" ? undefined : theme}
      className={cn(plexSans.variable, plexMono.variable, geologica.variable)}
    >
      <body>
        <title>Untraded</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <main className="mx-auto max-w-6xl px-4 py-8">
          <LogoHorizontal className="h-6 w-auto" />
          <SiteDown locale={locale} />
        </main>
      </body>
    </html>
  );
}
