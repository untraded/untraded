// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { FigureNote, gapText } from "@/components/gap-text";
import { Judged } from "@/components/judged";
import { LoadFailed } from "@/components/load-failed";
import { modeName } from "@/components/match/mode-name";
import { PositionRuler, RulerKey } from "@/components/position-ruler";
import { MetricLink } from "@/components/term";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { MatchSummary } from "@/lib/api";
import { number, percent, shownDifference, signed } from "@/lib/format";
import { MIN_SPREAD_MATCHES, zoneTrend } from "@/lib/position";
import { MIN_ROUNDS, type SelfMetric, type SelfRow, selfRows, tally } from "@/lib/self-norm";
import { termOf } from "@/lib/terms";

/** Decimals of each figure, as the match page shows them elsewhere (ratings to the hundredth,
 * ADR and KAST whole, K–D whole and signed). */
const DIGITS: Record<SelfMetric, number> = {
  untraded: 2,
  adr: 0,
  kast: 0,
  kd: 0,
  untraded_deaths: 2,
};

/** Decimals of the usual figure, and of the gap to it: a median between two whole K–D keeps its
 * half. */
const usualDigits = ({ id, norm }: SelfRow) =>
  id === "kd" && norm && !Number.isInteger(norm.median) ? 1 : DIGITS[id];

/** The metric behind each figure, for the way to its formula. */
const FORMULA: Record<SelfMetric, string> = {
  untraded: "rating.untraded",
  adr: "base.adr",
  kast: "base.kast",
  kd: "base.kd_diff",
  untraded_deaths: "trade.untraded_deaths",
};

/**
 * The top of the match page, beside what to review: what the match's five figures come to, in one
 * line without a score of our own, then each against the
 * same figure over the player's previous ready matches (at most 30). Each row gives the value,
 * the median of the previous matches, the graduated ruler (band = their 10th to 90th percentile,
 * bar = that median, square = this match; better always on the right), a word for the
 * zone and the gap to the median; each name opens its formula, and the rating's row leads to its
 * breakdown. Below `MIN_SPREAD_MATCHES` previous values, no ruler and a line that says why; `previous` is `null` when they could not be read.
 */
export async function SelfNorm({
  match,
  previous,
  failed,
  locale,
}: {
  match: MatchSummary;
  previous: MatchSummary[] | null;
  /** The page's address when the API failed to give them. */
  failed?: string;
  locale: Locale;
}) {
  const t = await getTranslations("match.self");
  const m = await getTranslations("match");
  const s = await getTranslations("sessions");
  const toBreakdown = m("context.toBreakdown");
  // The previous matches are of every mode: said plainly when some are not of this match's.
  const others = (previous ?? []).filter((past) => past.mode !== match.mode).length;
  const mode = modeName(m, match.mode);
  const count = previous?.length ?? 0;
  const rows = selfRows(match, previous ?? []);

  const format = (id: SelfMetric, value: number | null, digits: number) =>
    id === "kast"
      ? percent(value, locale)
      : id === "kd"
        ? signed(value, locale, digits)
        : number(value, locale, digits);
  // The match minus the usual figure, from the two figures as shown, so that it never contradicts them
  // (81 against 75 is 6 higher); KAST in points.
  const gapOf = (row: SelfRow) => {
    const digits = usualDigits(row);
    const shown = shownDifference(row.value, row.norm?.median, digits, DIGITS[row.id]);
    const text = signed(shown, locale, digits);
    const judged = row.position ? zoneTrend(row.position.zone) : "same";
    const written = row.id === "kast" ? t("points", { gap: text }) : text;
    return gapText(s, written, row.better, judged);
  };

  // One line for the whole panel when the previous matches are the reason no row has a ruler.
  const why =
    previous === null
      ? failed
        ? null
        : t("unavailable")
      : count === 0
        ? t("none")
        : count < MIN_SPREAD_MATCHES
          ? t("needsMatches", { min: MIN_SPREAD_MATCHES, count })
          : null;
  const sum = tally(rows);
  const anyRuler = sum !== null;
  const verdict =
    sum &&
    (sum.better + sum.worse === 0
      ? t("sum.none")
      : [
          t(`sum.${sum.better === 0 ? "worse" : sum.worse === 0 ? "better" : "both"}`, sum),
          sum.same > 0 && t("sum.same", sum),
        ]
          .filter(Boolean)
          .join(", "));

  return (
    <Panel
      title={count === 0 ? t("titleNone") : count === 1 ? t("titleOne") : t("title", { count })}
      aside={
        anyRuler && (
          <span>
            {t("better")} <span aria-hidden="true">▸</span>
          </span>
        )
      }
      flush
    >
      {verdict && (
        <p className="border-b border-line-soft py-2 text-sm font-semibold">{verdict}.</p>
      )}
      <ul>
        {rows.map((row) => {
          const name = t(`metric.${row.id}`);
          const value = format(row.id, row.value, DIGITS[row.id]);
          const usual = row.norm ? format(row.id, row.norm.median, usualDigits(row)) : null;
          const tone = row.position ? zoneTrend(row.position.zone) : null;
          const zone = row.position ? t(`zone.${row.position.zone}`) : null;
          const gap = row.gap === null ? null : gapOf(row);
          // "Your usual" says it already; the other words take what they compare with.
          const than = row.position && row.position.zone !== 2 ? t("than") : null;
          const note =
            row.missing === "noValue"
              ? t(row.id === "untraded" ? "noRating" : "noValue")
              : row.missing === "noHistory" && count > 0
                ? t("noHistory")
                : row.missing === "few" && count >= MIN_SPREAD_MATCHES
                  ? t("few", { min: MIN_SPREAD_MATCHES, count: row.norm?.count ?? 0 })
                  : row.missing === "flat"
                    ? t("flat")
                    : null;
          return (
            <li
              key={row.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-line-soft py-2 first:border-t-0 sm:grid-cols-[minmax(7rem,1fr)_5.75rem_minmax(6.5rem,1.6fr)_11.5rem]"
            >
              <span className="text-sm leading-tight font-medium">
                <MetricLink id={FORMULA[row.id]} name={name} term={termOf(FORMULA[row.id])} />
                {row.id === "untraded" && row.value !== null && (
                  <a
                    href="#match-rating"
                    // Its tall target goes down, into the row's own space: over it is another link.
                    className="-mt-0.5 -mb-1.5 block w-fit pt-0.5 pb-1.5 text-[0.8125rem] font-normal text-link underline underline-offset-3 pointer-coarse:-mb-5 pointer-coarse:pb-5"
                  >
                    {toBreakdown}
                  </a>
                )}
                <FigureNote
                  notes={[
                    row.id === "untraded_deaths" && t("perRound"),
                    row.better === "lower" && s("lowerBetter"),
                  ]}
                  className="block text-[0.8125rem] font-normal text-muted-foreground"
                />
              </span>
              {/* With a ruler, its label says the value and the usual one: read once. */}
              <span
                aria-hidden={row.position ? true : undefined}
                className="text-right leading-tight"
              >
                <span className="font-semibold tabular-nums">{value}</span>
                {usual !== null && (
                  <span className="block text-[0.8125rem] text-muted-foreground tabular-nums">
                    {t("usual", { value: usual })}
                  </span>
                )}
              </span>
              <div className="col-span-2 sm:col-span-1">
                {row.position && tone && zone ? (
                  <PositionRuler
                    position={row.position}
                    tone={tone}
                    label={t("label", {
                      name,
                      value,
                      usual: usual ?? "",
                      zone: than ? `${zone} ${than}` : zone,
                      gap: gap ?? "",
                    })}
                  />
                ) : (
                  note && <p className="text-sm text-muted-foreground">{note}</p>
                )}
              </div>
              {(zone || gap) && (
                <p
                  // Read with the ruler's label: said once to a screen reader.
                  aria-hidden={zone ? true : undefined}
                  className="col-span-2 flex flex-wrap items-baseline gap-x-1.5 text-[0.8125rem] leading-tight sm:col-span-1 sm:block"
                >
                  {zone && tone && (
                    <Judged trend={tone} className="font-semibold">
                      {zone}
                    </Judged>
                  )}
                  {gap && (
                    <span className="text-muted-foreground tabular-nums sm:block">
                      {than && `${than}, `}
                      {zone ? (
                        <span className="whitespace-nowrap">{gap}</span>
                      ) : (
                        t("gapOnly", { gap })
                      )}
                    </span>
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {failed && <LoadFailed part="previous" href={failed} className="border-t border-line-soft" />}
      {(anyRuler || why || others > 0) && (
        <div className="flex flex-col gap-1.5 border-t border-line-soft py-2 text-sm text-muted-foreground">
          {why && <p>{why}</p>}
          {others > 0 && (
            <p className="text-foreground">{t("otherModes", { others, count, mode })}</p>
          )}
          {anyRuler && (
            <>
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                <RulerKey mark="value">{t("legendDot")}</RulerKey>
                <RulerKey mark="median">{t("legendMedian")}</RulerKey>
                <RulerKey mark="band">{t("legendBand")}</RulerKey>
              </ul>
              <p>{t("legendNote", { count, rounds: MIN_ROUNDS })}</p>
            </>
          )}
        </div>
      )}
    </Panel>
  );
}
