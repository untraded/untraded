// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { gapText } from "@/components/gap-text";
import { Judged } from "@/components/judged";
import { Loading, SkeletonLine } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";
import type { Locale } from "@/i18n/locale";
import { apiGetOptional, type SessionList, type SessionReport } from "@/lib/api";
import { compare, deltaOf, metric, referenceGap } from "@/lib/format";
import { againstOf, judge } from "@/lib/judge";
import { whoOf } from "@/lib/reference";

/** The bar's title, with the metric's name over its id where the bar is one line. Its width is its
 * own there, so that neither the facts nor what is under the bar move when the player's value
 * comes. */
export const TITLE =
  "flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 xl:w-72 xl:shrink-0 xl:flex-col xl:flex-nowrap xl:items-start";

/** The place of the player's value: as wide and, on a phone, as tall, whether it is there, on its way
 * or missing. */
const VALUE =
  "grid min-w-0 max-w-full basis-96 content-start leading-tight max-sm:min-h-12 lg:ml-auto";

/**
 * A formula's context bar, which also holds the page's title: the metric's name and id, then its
 * family, version, unit and which way is better, and at the right the player's value on their last
 * session (`children`, streamed in).
 */
export async function FormulaContext({
  name,
  id,
  family,
  version,
  unit,
  better,
  label,
  children,
}: {
  name: string;
  id: string;
  family: string;
  version: string;
  unit: string;
  better: ReactNode;
  label: string;
  children: ReactNode;
}) {
  const t = await getTranslations("formulas.context");
  const facts = [
    { key: "family", value: family },
    { key: "version", value: <span className="tabular-nums">{version}</span> },
    { key: "unit", value: unit },
    { key: "better", value: better },
  ];
  return (
    <ContextBar label={label}>
      <div className={TITLE}>
        <h1 className="text-lg leading-tight font-semibold text-balance">{name}</h1>
        <code translate="no" className="font-mono text-xs break-all text-muted-foreground">
          {id}
        </code>
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1.5 xl:shrink-0 xl:flex-nowrap">
        {facts.map((fact) => (
          <div key={fact.key} className="grid leading-tight">
            <dt className="text-[0.6875rem] text-muted-foreground">{t(fact.key)}</dt>
            <dd className="text-[0.8125rem] font-medium whitespace-nowrap">{fact.value}</dd>
          </div>
        ))}
      </dl>
      {children}
    </ContextBar>
  );
}

/** The player's value while it loads, never announced. */
export function YourSessionSkeleton() {
  return (
    <Loading announce={false} className={VALUE}>
      <SkeletonLine className="text-[0.6875rem]" width="w-24" />
      <SkeletonLine className="text-[0.9375rem]" width="w-32" />
    </Loading>
  );
}

/**
 * The player's value on their last session, an extra the page stands without: streamed, so the
 * formula does not wait on the session's report. The value opens the report; the gap to the
 * reference follows when there is one to compare with, as the report writes it (which way the number
 * went, in points between two shares), after the report's own verdict or why there is none: never
 * the colour alone. Without a value to give, a dash in its place: it had one while it loaded.
 */
export async function YourSession({ id, locale }: { id: string; locale: Locale }) {
  const latest = (await apiGetOptional<SessionList>("/sessions?limit=1&offset=0"))?.items[0];
  const report = latest
    ? await apiGetOptional<SessionReport>(`/sessions/${encodeURIComponent(latest.id)}`)
    : null;
  const mine = report?.metrics.find((c) => c.metric_id === id);
  const [t, s] = await Promise.all([getTranslations("formulas"), getTranslations("sessions")]);
  const label = <dt className="text-[0.6875rem] text-muted-foreground">{t("yourSession")}</dt>;
  if (!mine || !report) {
    return (
      <dl className={VALUE}>
        {label}
        <dd className="text-[0.9375rem] text-muted-foreground">
          {metric(null, "", "value", locale)}
        </dd>
      </dl>
    );
  }
  const { kind } = compare(mine, report.rounds);
  const { trend, word } = judge(mine, report.rounds);
  const who = whoOf(report.reference);
  const against = who && againstOf(word);
  // A signed figure has no share of its reference: its gap is a difference.
  const signed = kind === "units" ? deltaOf(mine, locale) : referenceGap(mine, locale);
  const gap = gapText(s, signed, mine.better, trend);
  return (
    <dl className={VALUE}>
      {label}
      <dd className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
        <Link
          href={`/sessions/${encodeURIComponent(report.id)}`}
          className="text-[0.9375rem] font-semibold underline decoration-muted-foreground underline-offset-3 hover:decoration-foreground"
        >
          <span className="sr-only">{t("openReport")}, </span>
          {metric(mine.session, mine.unit, mine.basis, locale)}
        </Link>
        {kind !== "neutral" && kind !== "none" && (
          <Judged trend={trend} className="text-xs sm:whitespace-nowrap">
            {`${s(word)}${against ? ` ${s(`against.${against}`, { who })}` : ""} · ${gap}`}
          </Judged>
        )}
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {s("vsReference", { value: metric(mine.reference, mine.unit, mine.basis, locale) })}
        </span>
      </dd>
    </dl>
  );
}
