// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { BarColor } from "@/components/bar-color";
import { PwaSetup } from "@/components/pwa/pwa-setup";
import { AppShell } from "@/components/shell/app-shell";
import { TimeZoneSync } from "@/components/time-zone-sync";
import { pickTheme, SIDEBAR_COOKIE, THEME_COOKIE } from "@/i18n/locale";
import { getMe } from "@/lib/api";
import { cn } from "@/lib/cn";
import { siteUrl } from "@/lib/site";
import { themeColor } from "@/lib/theme-color";
import { geologica, plexMono, plexSans } from "./fonts";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("landing");
  return {
    // The share image and the icons are linked from the site's public address rather than from the
    // container's own `localhost`.
    metadataBase: siteUrl(),
    title: { default: "Untraded", template: "%s · Untraded" },
    description: t("lead"),
    // Out of search engines, but for the public pages of an instance that asks for it
    // (`lib/search-engines.ts`).
    robots: { index: false, follow: false },
    // Linked by hand: a route of ours (`app/manifest.webmanifest/route.ts`), not `app/manifest.ts`.
    manifest: "/manifest.webmanifest",
    // Installed from Safari's Share menu: the app's name, and a status bar in the system's theme.
    appleWebApp: { capable: true, title: "Untraded", statusBarStyle: "default" },
  };
}

/** The browser's bar takes the colour of the shell, or of the page for who is signed out, in the
 * player's theme (`lib/theme-color.ts`); on a page with a map of its own, `BarColor` follows it. */
export async function generateViewport(): Promise<Viewport> {
  // Without the API, the layout says so: not the colour of a bar.
  const [me, store] = await Promise.all([getMe().catch(() => null), cookies()]);
  return { themeColor: themeColor(pickTheme(store.get(THEME_COOKIE)?.value), me !== null) };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, me, store, timeZone] = await Promise.all([
    getLocale(),
    getMe(),
    cookies(),
    getTimeZone(),
  ]);
  const theme = pickTheme(store.get(THEME_COOKIE)?.value);
  return (
    <html
      lang={locale}
      data-theme={theme === "system" ? undefined : theme}
      className={cn(plexSans.variable, plexMono.variable, geologica.variable)}
    >
      <body>
        <TimeZoneSync current={timeZone} />
        <PwaSetup />
        <BarColor shell={me !== null} />
        {me ? (
          <AppShell me={me} collapsed={store.get(SIDEBAR_COOKIE)?.value !== "expanded"}>
            {children}
          </AppShell>
        ) : (
          <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
        )}
      </body>
    </html>
  );
}
