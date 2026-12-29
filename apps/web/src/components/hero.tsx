// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { Skeleton, SkeletonLine } from "@/components/skeleton";
import { cn } from "@/lib/cn";
import type { HeadlineSize } from "@/lib/headline";

const HEIGHT = {
  // The home page's first screen, whatever the words; the report has its heading above.
  screen: "lg:min-h-[min(calc(100svh-6rem),44rem)]",
  page: "lg:min-h-[min(calc(100svh-15rem),34rem)]",
} as const;

const SIZE: Record<HeadlineSize, string> = {
  large: "text-[clamp(2.5rem,5.2cqw,4.5rem)] leading-none tracking-[-0.045em]",
  medium: "text-[clamp(1.875rem,3.7cqw,3.125rem)] leading-[1.05] tracking-[-0.035em]",
  small: "text-[clamp(1.5rem,2.6cqw,2.125rem)] leading-[1.14] tracking-[-0.025em]",
};

/**
 * A page's first screen: the one thing to read, in large type, and the model of a map beside it
 * (under it on a phone). It runs edge to edge of the content area while its words line up with the
 * page's (`cqw`, as `ContextBar`). Without a picture, the words take the width.
 */
export function Hero({
  picture,
  height = "screen",
  labelledBy,
  children,
}: {
  picture: ReactNode;
  height?: keyof typeof HEIGHT;
  labelledBy?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      className={cn(
        "mx-[calc(50%-50cqw)]",
        picture
          ? "max-lg:flex max-lg:flex-col max-lg:gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-x-4 lg:pl-[calc(50cqw-50%)]"
          : "px-[calc(50cqw-50%)]",
        picture && HEIGHT[height],
      )}
    >
      <div className={cn("min-w-0", picture && "px-4 md:px-8 lg:self-center lg:px-0 lg:py-4")}>
        {children}
      </div>
      {picture}
    </section>
  );
}

export function HeroTitle({
  id,
  size,
  children,
}: {
  id?: string;
  size: HeadlineSize;
  children: ReactNode;
}) {
  return (
    <h2 id={id} className={cn("font-bold text-pretty", SIZE[size])}>
      {children}
    </h2>
  );
}

/** The sentence under the headline. */
export const HERO_LEAD = "mt-3 max-w-[31rem] text-lg leading-snug sm:mt-4 sm:text-xl";

/** A first screen on its way: the same places, the picture's left as the page's ground. */
export function HeroSkeleton({
  height = "screen",
  above = false,
}: {
  height?: keyof typeof HEIGHT;
  /** A line over the headline (the home page's session). */
  above?: boolean;
}) {
  return (
    <Hero
      height={height}
      picture={<div className="aspect-[4/3] sm:aspect-[16/9] lg:aspect-auto" />}
    >
      {above && <SkeletonLine className="mb-3 text-base sm:mb-5" width="w-52" />}
      <SkeletonLine className={SIZE.large} width="w-4/5" />
      <SkeletonLine className={SIZE.large} width="w-3/5" />
      <SkeletonLine className={HERO_LEAD} width="w-full" />
      <Skeleton className="mt-5 h-[4.5rem] w-52 sm:mt-6 sm:h-24" />
      <Skeleton className="mt-5 h-9 w-full sm:mt-7 sm:w-48" />
    </Hero>
  );
}
