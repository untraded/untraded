// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Play } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { HERO_LEAD, Hero, HeroTitle } from "@/components/hero";
import { ReliefBare, ReliefProof } from "@/components/relief-proof";
import { Explained } from "@/components/term";
import { buttonVariants } from "@/components/ui/button";
import type { Theme } from "@/i18n/locale";
import type { Advice, SessionReport } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName } from "@/lib/format";
import { headline, headlineSize } from "@/lib/headline";
import { momentHref } from "@/lib/match";
import { isDrawn } from "@/lib/proof-view";
import { costOf, firstProofMap, onlyMap, type RoundsToWatch, roundsToWatch } from "@/lib/report";

/** The `id` of the first priority's title. */
export const TITLE_ID = "first-priority";

/**
 * The first screen of the home page: the latest session's first priority in large type, what to do
 * about it (each term a new player may not know explained behind the word), the rounds it lost, the
 * page's one primary button, and its first proof on the model of the map. Without a proof to open,
 * the bare model; without a model, the words alone. The report opens on the rounds instead
 * (`Opening` in `priorities.tsx`).
 */
export async function FirstPriority({
  item,
  text,
  report,
  me,
  theme,
  above,
  reportHref,
}: {
  item: Advice;
  /** The finding, in the chosen tone. */
  text: string;
  report: SessionReport;
  /** The player's Steam id, to find them in the round; null shows the bare model. */
  me: string | null;
  theme: Theme;
  /** Over the headline: the session, where the page does not already name it. */
  above?: ReactNode;
  /** The session's report. */
  reportHref: string;
}) {
  const [t, home] = await Promise.all([getTranslations("advice"), getTranslations("dashboard")]);
  const { fact, rest } = headline(text);
  const watch = roundsToWatch(item.evidence, report.match_list);
  const picture = proofPicture({ item, watch, report, me, theme });
  return (
    <Hero picture={picture} labelledBy={TITLE_ID}>
      {above}
      <HeroTitle id={TITLE_ID} size={headlineSize(fact)}>
        {fact}
      </HeroTitle>
      {rest && (
        <p className={HERO_LEAD}>
          <Explained text={rest} title={fact} />
        </p>
      )}
      <Cost item={item} watch={watch} place={placeOf(t, item, watch, report)} />
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2.5 sm:mt-7">
        {watch && (
          <WatchLink watch={watch} item={item} session={report.id} label={t} variant="default" />
        )}
        <Link
          href={reportHref}
          className={
            watch
              ? "inline-flex min-h-9 items-center font-semibold text-link underline decoration-1 underline-offset-3 hover:decoration-2"
              : cn(buttonVariants(), "max-sm:w-full")
          }
        >
          {home("openReport")}
        </Link>
      </div>
    </Hero>
  );
}

/** A finding's first proof on the model of its map; the bare model without a proof to open; `null`
 * on a map we have not drawn. */
export function proofPicture({
  item,
  watch,
  report,
  me,
  theme,
  beside = false,
}: {
  item: Advice;
  watch: RoundsToWatch | null;
  report: SessionReport;
  /** The player's Steam id, to find them in the round; null shows the bare model. */
  me: string | null;
  theme: Theme;
  /** Beside the report's rounds, in a column narrower than the home page's. */
  beside?: boolean;
}): ReactNode {
  const map = watch ? watch.first.map : firstProofMap(report);
  if (!isDrawn(map)) return null;
  return watch && me ? (
    <ReliefProof
      proof={watch.first}
      rule={item.rule_id}
      session={report.id}
      me={me}
      theme={theme}
      beside={beside}
    />
  ) : (
    <ReliefBare map={map} theme={theme} />
  );
}

/** The way to a finding's first proof, and how many rounds it leads through. */
export function WatchLink({
  watch,
  item,
  session,
  label: t,
  variant,
}: {
  watch: RoundsToWatch;
  item: Advice;
  session: string;
  label: Awaited<ReturnType<typeof getTranslations<"advice">>>;
  variant: "default" | "outline";
}) {
  const { matchId, round, tick, event } = watch.first;
  const rounds = roundNumbers(watch, t);
  return (
    <Link
      href={momentHref(matchId, round, { tick, event, rule: item.rule_id, session })}
      className={cn(buttonVariants({ variant }), "max-sm:w-full")}
    >
      <Play aria-hidden="true" />
      {watch.rounds === 1 ? t("reviewOne", { round }) : t("review", { count: watch.rounds })}
      <span className="sr-only">
        {`${rounds ? `, ${rounds}` : ""}, ${t(`rules.${item.rule_id}.label`)}`}
      </span>
    </Link>
  );
}

/** Which rounds "watch the rounds" goes through: "Rounds 3, 7, 12", or by map when they are in
 * several matches. `null` for one round alone, which the button itself names. */
function roundNumbers(
  watch: RoundsToWatch,
  t: Awaited<ReturnType<typeof getTranslations<"advice">>>,
): string | null {
  if (watch.rounds === 1) return null;
  const [only, ...others] = watch.matches;
  if (only && others.length === 0) return t("roundNumbers", { rounds: only.rounds.join(", ") });
  return watch.matches
    .map(({ map, rounds }) => t("roundNumbersOn", { map: mapName(map), rounds: rounds.join(", ") }))
    .join(" · ");
}

/** ", all on Cache", where the session has other maps (`onlyMap`); else nothing. */
export function placeOf(
  t: Awaited<ReturnType<typeof getTranslations<"advice">>>,
  { args }: Advice,
  watch: RoundsToWatch | null,
  report: SessionReport,
): string {
  const map = onlyMap(watch, args, report.match_list);
  return map ? t("allOn", { count: args.rounds_touched, map: mapName(map) }) : "";
}

/** What the finding cost, as `costOf` words it. */
async function Cost({
  item,
  watch,
  place,
}: {
  item: Advice;
  watch: RoundsToWatch | null;
  place: string;
}) {
  const t = await getTranslations("advice");
  const { rounds_lost: lost, rounds_touched: count } = item.args;
  const { figure, unit, among } = costOf(item.args, watch);
  const rounds = watch && roundNumbers(watch, t);
  return (
    <p className="mt-4 flex items-center gap-4 text-lg leading-tight font-medium sm:mt-6 sm:gap-5 sm:text-[1.375rem]">
      {/* Its own width, not a column's, and back by the space a figure keeps at its left: it starts
          where the title does. */}
      <span className="-ml-[0.03em] font-heading text-[clamp(4.5rem,10cqw,8rem)] leading-[0.8] font-extrabold tracking-[-0.05em] text-highlight [font-feature-settings:normal]">
        {figure}
      </span>{" "}
      <span>
        <span className="block">
          {t(unit, { count })}
          {place}
        </span>{" "}
        <span className="block">{t(among, { count, lost })}</span>
        {/* Beside a figure taller than two lines, a third one takes no room. A phone's figure is
            not: there, the link under it names them. */}
        {rounds && (
          <span className="mt-1 block text-[0.9375rem] font-normal text-muted-foreground tabular-nums max-sm:hidden">
            {rounds}
          </span>
        )}
      </span>
    </p>
  );
}
