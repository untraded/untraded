// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Compass } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { ROUND_PLACE, RoundLegend, RoundMark, SideMark } from "@/components/round-mark";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { mapName, number, score } from "@/lib/format";
import { SAMPLE, sampleFacts, sampleHalves } from "@/lib/landing";

/**
 * What a player gets, at the top of the landing page: one priority as the report writes it, the
 * rounds that prove it on their match's strip (drawn as the report draws them), and what to do.
 * An example on invented data, and it says so. Plain markup: in the visitor's language and theme,
 * with nothing to download.
 */
export async function LandingSample({ locale }: { locale: Locale }) {
  const [t, advice, actions] = await Promise.all([
    getTranslations("landing.sample"),
    getTranslations("advice"),
    getTranslations("actions"),
  ]);
  const facts = sampleFacts();
  return (
    <Panel
      title={t("title")}
      aside={t("note")}
      bodyClassName="flex flex-col gap-3.5 px-4 py-3.5 sm:gap-4 sm:py-4"
    >
      <div className="flex flex-col gap-1">
        <p className="text-[1.0625rem] leading-snug font-semibold text-pretty">
          {advice(`rules.${SAMPLE.rule}.coach`, { events: facts.events })}
        </p>
        <p className="text-[0.8125rem] text-muted-foreground">
          {advice("costLong", { touched: facts.events, lost: facts.lost })}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="text-[0.8125rem] font-medium text-muted-foreground">
          {t("rounds", {
            count: facts.events,
            map: mapName(SAMPLE.map),
            score: score(facts.wins, facts.losses, "A"),
          })}
        </p>
        <p className="sr-only">{t("strip", { rounds: SAMPLE.marked.join(", ") })}</p>
        <div aria-hidden="true" className="flex flex-col gap-2">
          {sampleHalves().map((half) => (
            <div key={half[0]?.round} className="flex items-end gap-1 sm:gap-2">
              {half[0] && (
                <SideMark
                  side={half[0].side}
                  className="w-4 shrink-0 pb-1 max-sm:flex-col max-sm:text-[0.6875rem] sm:w-7"
                />
              )}
              <div className="grid flex-1 grid-cols-12">
                {half.map((round) => (
                  <span key={round.round} className={cn(ROUND_PLACE, "h-9")}>
                    <RoundMark won={round.won} review={round.marked ? round.round : undefined} />
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
        <RoundLegend
          lost={advice("strip.lost")}
          won={advice("strip.won")}
          review={advice("strip.review")}
        />
      </div>
      <p className="text-sm">
        {t("reference", {
          session: number(facts.perRound, locale, 2),
          reference: number(SAMPLE.reference, locale, 2),
        })}
      </p>
      <div className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5 border-t border-line-soft pt-3.5">
        <Compass aria-hidden="true" className="mt-0.5 size-4 text-muted-foreground" />
        <div>
          <p className="text-sm font-semibold">{actions(`${SAMPLE.action}.title`)}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{actions(`${SAMPLE.action}.how`)}</p>
        </div>
      </div>
    </Panel>
  );
}
