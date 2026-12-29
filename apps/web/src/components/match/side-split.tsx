// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { LoadFailed } from "@/components/load-failed";
import { MetricLink } from "@/components/term";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { MetricValue } from "@/lib/api";
import { number, percent } from "@/lib/format";
import { bySide, type Side } from "@/lib/match";

/**
 * The player's numbers on each side of the match, side by side. Values only: the two sides have
 * different round counts, and the session report is where numbers meet a reference.
 */
export async function SideSplit({
  metrics,
  failed,
  rounds,
  locale,
}: {
  /** `null` when the API could not give the player's metrics. */
  metrics: MetricValue[] | null;
  /** The page's address when the API failed to say: it is then a failure, not an absence. */
  failed?: string;
  rounds: Record<Side, number>;
  locale: Locale;
}) {
  const t = await getTranslations("match");
  const m = await getTranslations("matches");
  const s = await getTranslations("sessions");
  const has = metrics?.some((v) => v.scope === "ct" || v.scope === "t");
  const values = metrics ?? [];
  const pair = (id: string) => bySide(values, id);
  const rows: { id: string; name: string; ct: string; t: string }[] = [];
  const kills = pair("base.kills");
  const deaths = pair("base.deaths");
  const kd = (k: number | null | undefined, d: number | null | undefined) =>
    `${number(k, locale)}–${number(d, locale)}`;
  rows.push({
    id: "base.kd_diff",
    name: t("kd"),
    ct: kd(kills.ct, deaths.ct),
    t: kd(kills.t, deaths.t),
  });
  const adr = pair("base.adr");
  rows.push({
    id: "base.adr",
    name: m("adr"),
    ct: number(adr.ct, locale),
    t: number(adr.t, locale),
  });
  const kast = pair("base.kast");
  rows.push({
    id: "base.kast",
    name: m("kast"),
    ct: percent(kast.ct, locale),
    t: percent(kast.t, locale),
  });
  const untraded = pair("trade.untraded_deaths");
  rows.push({
    id: "trade.untraded_deaths",
    name: m("untraded"),
    ct: number(untraded.ct, locale),
    t: number(untraded.t, locale),
  });
  const won = pair("duel.opening_kills");
  const tried = pair("duel.opening_attempts");
  const of = (w: number | null | undefined, n: number | null | undefined) =>
    t("ofTried", { won: number(w, locale), tried: number(n, locale) });
  rows.push({
    id: "duel.opening_success_pct",
    name: t("openings"),
    ct: of(won.ct, tried.ct),
    t: of(won.t, tried.t),
  });
  const urating = pair("rating.untraded");
  rows.push({
    id: "rating.untraded",
    name: m("urating"),
    ct: number(urating.ct, locale, 2),
    t: number(urating.t, locale, 2),
  });
  const level = pair("rating.untraded_level");
  rows.push({
    id: "rating.untraded_level",
    name: m("level"),
    ct: number(level.ct, locale, 2),
    t: number(level.t, locale, 2),
  });

  return (
    <Panel title={t("bySide")} flush>
      {has ? (
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-[0.8125rem] text-muted-foreground">
              <th scope="col" className="py-2 text-left font-medium">
                <span className="sr-only">{s("metric")}</span>
              </th>
              <th scope="col" className="w-24 px-3 py-2 text-right font-semibold">
                <span className="text-side-ct">CT</span>
                <span className="block font-normal">{t("sideRounds", { rounds: rounds.CT })}</span>
              </th>
              <th scope="col" className="w-24 py-2 text-right font-semibold">
                <span className="text-side-t">T</span>
                <span className="block font-normal">{t("sideRounds", { rounds: rounds.T })}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name} className="border-t border-line-soft">
                <th scope="row" className="py-2 text-left font-normal">
                  <MetricLink id={row.id} name={row.name} />
                </th>
                <td className="px-3 py-2 text-right">{row.ct}</td>
                <td className="py-2 text-right">{row.t}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : failed ? (
        <LoadFailed part="sides" href={failed} />
      ) : (
        <p className="py-3 text-sm text-muted-foreground">{t("sideMissing")}</p>
      )}
    </Panel>
  );
}
