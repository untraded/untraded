// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { slots } from "@/components/skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import type { Countdown } from "@/lib/first-report";
import { number } from "@/lib/format";

/**
 * How far a player is from being compared with themselves, which is what their priorities need: the
 * matches they have out of those it takes, and what brings the next ones. `action` is the way to
 * get more matches, when there is one to take. While FACEIT confirms their match, their level may
 * give them a reference before any count is reached: the panel says so, and counts nothing.
 */
export async function FirstPriorities({
  countdown,
  levelPending,
  established,
  action,
}: {
  countdown: Countdown;
  /** A reference by FACEIT level may come within minutes. */
  levelPending: boolean;
  /** The player already had priorities, or a reference: only the comparison is missing. */
  established: boolean;
  action: { href: string; label: string } | null;
}) {
  const [t, locale] = await Promise.all([getTranslations("start"), getLocale() as Promise<Locale>]);
  const { needMatches, needRounds, reached } = countdown;
  const have = Math.min(countdown.matches, needMatches);
  return (
    <Panel title={t(established ? "referenceTitle" : "firstTitle")}>
      <p className="text-lg leading-tight font-semibold">
        {levelPending
          ? t("levelPending")
          : reached
            ? t(established ? "referenceReached" : "firstReached")
            : have === needMatches
              ? t(established ? "referenceRounds" : "firstRounds", {
                  rounds: number(countdown.rounds, locale),
                  need: number(needRounds, locale),
                })
              : t(established ? "referenceCount" : "firstCount", { have, need: needMatches })}
      </p>
      {/* The same count drawn: the sentence above says it. */}
      {!levelPending && (
        <div aria-hidden="true" className="mt-2.5 flex max-w-xs gap-1">
          {slots(needMatches).map((key, i) => (
            <span
              key={key}
              className={cn("h-1.5 flex-1 rounded-full", i < have ? "bg-foreground" : "bg-muted")}
            />
          ))}
        </div>
      )}
      <p className="mt-2.5 max-w-prose text-sm text-muted-foreground">
        {levelPending
          ? t("levelPendingLead", { need: needMatches, needRounds })
          : t(reached ? "firstReachedLead" : "firstLead", { need: needMatches, needRounds })}
      </p>
      {action && (
        <Link
          href={action.href}
          className={cn(buttonVariants({ variant: "outline" }), "mt-3 max-md:w-full")}
        >
          {action.label}
        </Link>
      )}
    </Panel>
  );
}
