// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A part of a page the API could not give: said as a failure, never as a fact ("no priority yet").
// "Try again" is a plain link to the page itself: a full load asks the API again, where the router
// could keep its copy, and it works without the page's scripts.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { HERO_LEAD, Hero, HeroTitle } from "@/components/hero";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type Part =
  | "sessions"
  | "report"
  | "arrivals"
  | "followed"
  | "review"
  | "rating"
  | "sides"
  | "previous"
  | "teamFindings"
  | "teamMatches";

/** In a panel: what could not be loaded, and the way to try again. */
export async function LoadFailed({
  part,
  href,
  className,
}: {
  part: Part;
  /** The page's own address. */
  href: string;
  className?: string;
}) {
  const t = await getTranslations("loadFailed");
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2.5 py-3", className)}>
      <p className="max-w-prose">{t(`parts.${part}`)}</p>
      <a href={href} className={buttonVariants({ variant: "outline" })}>
        {t("retry")}
        <span className="sr-only">{`, ${t(`parts.${part}`)}`}</span>
      </a>
    </div>
  );
}

/** As a page's first screen: the same, with the ways out of it. */
export async function ScreenFailed({
  part,
  href,
  above,
  ways,
}: {
  part: Part;
  href: string;
  /** Over the headline, as on the page that failed. */
  above?: ReactNode;
  /** Pages that may still answer. */
  ways: { href: string; label: string }[];
}) {
  const t = await getTranslations("loadFailed");
  return (
    <Hero picture={null} labelledBy="load-failed">
      {above}
      <div role="alert">
        <HeroTitle id="load-failed" size="medium">
          {t(`parts.${part}`)}
        </HeroTitle>
        <p className={HERO_LEAD}>{t("lead")}</p>
      </div>
      <p className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2.5 sm:mt-7">
        <a href={href} className={cn(buttonVariants(), "max-sm:w-full")}>
          {t("retry")}
        </a>
        {ways.map((way) => (
          <Link
            key={way.href}
            href={way.href}
            className="inline-flex min-h-9 items-center text-link underline decoration-1 underline-offset-3 hover:decoration-2 pointer-coarse:min-h-11"
          >
            {way.label}
          </Link>
        ))}
      </p>
    </Hero>
  );
}
