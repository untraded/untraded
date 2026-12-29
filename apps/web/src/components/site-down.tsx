// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useSyncExternalStore } from "react";
import { SearchingCrosshair } from "@/components/searching-crosshair";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  type Locale,
  pickLocale,
  pickTheme,
  THEME_COOKIE,
  type Theme,
} from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { readCookie } from "@/lib/cookie";
import { boundAll } from "@/lib/punctuation";

type Texts = Record<
  "tag" | "title" | "pageTitle" | "lead" | "next" | "more" | "retry" | "home",
  string
>;
/** `messages/*.json`, `siteDown`, in both languages: written here by the build (`next.config.ts`). */
const TEXTS = boundAll(JSON.parse(process.env.SITE_DOWN_TEXTS ?? "") as Record<Locale, Texts>);
const never = () => () => {};

/** The visitor's language and theme, read in the browser as the server reads them: their cookies,
 * else the browser's languages and the system's theme. */
export function useBrowserLook(): { locale: Locale; theme: Theme } {
  const locale = useSyncExternalStore(
    never,
    () => pickLocale(readCookie(document.cookie, LOCALE_COOKIE), navigator.languages.join(",")),
    () => DEFAULT_LOCALE,
  );
  const theme = useSyncExternalStore(
    never,
    () => pickTheme(readCookie(document.cookie, THEME_COOKIE)),
    () => "system" as const,
  );
  return { locale, theme };
}

/**
 * What a visitor sees when a page fails, in the shape of the 404 page: what happened, in their
 * words and never the error's, then "Try again". It relies on nothing the failure may have taken
 * with it: no call to the API, no messages from the server.
 *
 * "Try again" loads the page from the server again. React's own `reset` would only draw the same
 * failed answer once more, and after an update the browser needs the new version's files anyway.
 */
export function SiteDown({
  locale,
  page = false,
}: {
  locale: Locale;
  /** One page failed inside the site's frame, which did answer: the title blames the page alone. */
  page?: boolean;
}) {
  const t = TEXTS[locale];
  return (
    <section lang={locale} className="mx-auto flex w-full max-w-xl flex-col gap-5 py-10 sm:py-16">
      <div role="alert" className="flex items-start gap-4">
        <SearchingCrosshair className="mt-1 size-12 shrink-0 text-foreground" />
        <div className="flex flex-col gap-1">
          <p className="font-mono text-xs text-muted-foreground">{t.tag}</p>
          <h1 className="text-2xl leading-tight font-semibold">{page ? t.pageTitle : t.title}</h1>
          <p className="text-muted-foreground">{t.lead}</p>
        </div>
      </div>
      <Panel title={t.next} bodyClassName="flex flex-col gap-4 py-3.5">
        <p className="text-sm">{t.more}</p>
        <div className="flex flex-wrap gap-2 border-t border-line-soft pt-3.5">
          <Button onClick={() => window.location.reload()}>{t.retry}</Button>
          {/* A full load, not a `Link`: the router may be what failed. */}
          <a href="/" className={cn(buttonVariants({ variant: "outline" }))}>
            {t.home}
          </a>
        </div>
      </Panel>
    </section>
  );
}
