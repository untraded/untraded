// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Info, Scale } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { FollowUpList } from "@/components/follow-up";
import { HabitBanner } from "@/components/habits";
import { type GapRow, MetricGaps } from "@/components/metric-gaps";
import { NotificationsOffer } from "@/components/notifications/notifications-offer";
import { PositionRuler, RulerLegend } from "@/components/position-ruler";
import { Priorities } from "@/components/priorities";
import { describeReference, sessionModes } from "@/components/reference";
import { ResultBadge } from "@/components/result-badge";
import { SESSION_MATCHES_ID } from "@/components/session-context";
import { Panel } from "@/components/ui/panel";
import { type Locale, pickTone, TONE_COOKIE } from "@/i18n/locale";
import { findMatch, type MatchDetail, type SessionReport } from "@/lib/api";
import {
  compare,
  dateRange,
  deltaOf,
  FEW_CASES,
  family,
  killDiff,
  MIN_CASES,
  mapName,
  metric,
  number,
  referenceGap,
  score,
  shortDay,
  shownGap,
  TREND_WORD,
  trend,
  trendClass,
  verdict,
} from "@/lib/format";
import { shown } from "@/lib/hidden-metrics";
import { catalogFor } from "@/lib/metric-docs-files";
import { discordLinkHref, type Notifications, offersNotifications } from "@/lib/notifications";
import { MIN_SPREAD_MATCHES, position, zoneTrend } from "@/lib/position";

const FAMILIES = ["base", "rating", "duel", "trade", "clutch", "util", "eco", "pos"];
const STANDOUT = 5;

/**
 * A session report: the priorities first with the context beside them (key figures against the
 * reference, follow-up of the previous priorities, matches), then every metric as its gap to the
 * reference. `back` adds the link to the session list.
 */
export async function Report({
  report,
  back,
  readOnly = false,
  notifications = null,
}: {
  report: SessionReport;
  back: boolean;
  /** The read-only demo: the priorities take no vote. */
  readOnly?: boolean;
  /** The player's notification channels, offered under the priorities while none is set up; null
   * offers nothing. */
  notifications?: Notifications | null;
}) {
  const t = await getTranslations("sessions");
  const families = await getTranslations("families");
  const formulas = await getTranslations("formulas");
  const advice = await getTranslations("advice");
  const columns = await getTranslations("matches");
  const matchText = await getTranslations("match");
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const tone = pickTone((await cookies()).get(TONE_COOKIE)?.value);
  const { reference } = report;
  const named = await describeReference(reference, locale, report.modes);
  const modes = await sessionModes(report.modes, locale);
  const mixed = (report.modes?.length ?? 0) > 1;

  // The matches the evidence comes from, to draw their rounds. One that fails to load leaves its
  // evidence as a plain list of rounds rather than breaking the report.
  const others = report.other_findings ?? [];
  const findings = [...report.advice, ...others];
  const ids = [...new Set(findings.flatMap((a) => a.evidence.map((e) => e.match_id)))];
  const matches = new Map<string, MatchDetail>();
  for (const match of await Promise.all(ids.map((id) => findMatch(id)))) {
    if (match) matches.set(match.id, match);
  }

  // Metric names in the player's language, from the formulas' catalog; the API gives English.
  const names = catalogFor(locale)?.names ?? {};
  const rows: GapRow[] = report.metrics
    .filter((c) => shown(c.metric_id))
    .map((c) => {
      const { kind, gap: value } = compare(c, report.rounds);
      const name = names[c.metric_id] ?? c.name;
      const perRound = c.basis === "per_round" ? t("perRound") : null;
      const valueText = metric(c.session, c.unit, c.basis, locale);
      const referenceText = metric(c.reference, c.unit, c.basis, locale);
      // A metric compared as a gap gets its ruler when the reference gives its landmarks.
      const where =
        kind === "ranked" || kind === "units"
          ? position(c.session, c.reference, c.reference_p10, c.reference_p90, c.better)
          : null;
      // The unit of a signed gap is said once, under the name ("per round"): not again in the gap.
      // Every gap is signed as the number moves (session minus reference); `trend` judges it.
      const signedGap = deltaOf(c, locale);
      const gapText =
        kind === "units"
          ? [signedGap, perRound].filter(Boolean).join(" ")
          : referenceGap(c, locale);
      // Only what is compared is judged: a rate over too few cases, a rare count, a neutral metric
      // or a missing comparison stays grey.
      const moved = kind === "units" ? trend(c) : kind === "ranked" ? verdict(c) : "same";
      const rulerGap = kind === "units" ? signedGap : gapText;
      const zoneName = where ? t(`zone.${where.zone}`) : "";
      return {
        id: c.metric_id,
        name,
        formula: formulas("open", { name }),
        family: families(family(c.metric_id)),
        perRound,
        value: valueText,
        reference: t("vsReference", { value: referenceText }),
        // What points the bar and ranks the row: the gap as written, the exact one breaking ties.
        gap: kind === "ranked" ? (shownGap(c) ?? value) : value,
        exact: value,
        kind,
        // What a rate stands on, said when it is little: under the name if ranked, in place of the
        // gap if too few to rank.
        cases:
          c.cases !== null && c.cases < FEW_CASES && (kind === "ranked" || kind === "few")
            ? t("casesOf", { count: c.cases })
            : null,
        // A signed metric reads as its difference in units; every other one as a share.
        gapText,
        trend: moved,
        trendWord: t(TREND_WORD[moved]),
        ruler: where
          ? {
              chart: (
                <PositionRuler
                  position={where}
                  tone={zoneTrend(where.zone)}
                  label={t("rulerLabel", {
                    name,
                    value: valueText,
                    reference: referenceText,
                    zone: zoneName,
                    gap: rulerGap,
                  })}
                />
              ),
              word: zoneName,
              gapNote: t("rulerGap", { gap: rulerGap }),
              tone: zoneTrend(where.zone),
            }
          : null,
      };
    });
  // Why no metric has its ruler, when the reference is the reason: too few of the player's own
  // matches, or too few players at their level. Said only when some metric is compared at all.
  const compared = rows.some((row) => row.kind === "ranked" || row.kind === "units");
  const noBand = reference.enough && compared && !rows.some((row) => row.ruler);
  const rulerMissing =
    noBand && reference.kind === "self" && reference.matches < MIN_SPREAD_MATCHES
      ? t("rulerNeedsMatches", { min: MIN_SPREAD_MATCHES, matches: reference.matches })
      : noBand && reference.kind === "level"
        ? t("rulerNeedsPlayers")
        : null;
  const byGap = (a: GapRow, b: GapRow) =>
    (a.gap ?? Number.POSITIVE_INFINITY) - (b.gap ?? Number.POSITIVE_INFINITY) ||
    (a.exact ?? 0) - (b.exact ?? 0);
  const groups = FAMILIES.map((key) => ({
    key,
    label: families(key),
    rows: rows.filter((row) => family(row.id) === key).sort(byGap),
  })).filter((group) => group.rows.length > 0);
  const ranked = rows.filter((row) => row.kind === "ranked").sort(byGap);
  const standout = reference.enough
    ? {
        worse: ranked.filter((row) => row.trend === "worse").slice(0, STANDOUT),
        better: ranked
          .filter((row) => row.trend === "better")
          .reverse()
          .slice(0, STANDOUT),
      }
    : null;

  return (
    <article className="flex flex-col gap-7">
      <header className="flex flex-col gap-2.5">
        {back && (
          <Link href="/sessions" className="text-sm text-muted-foreground hover:text-foreground">
            ← {t("back")}
          </Link>
        )}
        <h1 className="text-2xl leading-tight font-semibold text-balance sm:text-[1.75rem]">
          {t("titleOf", { date: shortDay(report.started_at, locale, timeZone) })}
        </h1>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-[0.9375rem] text-muted-foreground">
          <span>{dateRange(report.started_at, report.ended_at, locale, timeZone)}</span>
          <span>{t("count", { matches: report.matches, rounds: report.rounds })}</span>
          {modes && <span>{modes}</span>}
          <span className="font-semibold text-foreground">
            {t("recordLong", { wins: report.wins, losses: report.losses, ties: report.ties })}
          </span>
        </p>
        {named.short ? (
          <p className="flex max-w-[78ch] gap-2.5 text-sm text-muted-foreground">
            <Scale aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
              <span className="font-semibold text-foreground">
                {t("referenceLabel", { reference: named.short })}
              </span>{" "}
              {named.sentence}
            </span>
          </p>
        ) : (
          <div className="flex max-w-[78ch] gap-3 rounded-lg border border-border bg-card px-3.5 py-3 text-sm">
            <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div>
              <p className="font-semibold">{t("noReferenceTitle")}</p>
              <p className="text-muted-foreground">{named.sentence}</p>
            </div>
          </div>
        )}
      </header>

      {report.top_habit && <HabitBanner habit={report.top_habit} tone={tone} locale={locale} />}

      <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_18.75rem]">
        <div className="flex min-w-0 flex-col gap-3.5">
          <Priorities
            advice={report.advice}
            others={others}
            sessionId={report.id}
            locale={locale}
            tone={tone}
            hasReference={reference.enough}
            matches={matches}
            readOnly={readOnly}
          />
          {notifications && <Offer notifications={notifications} locale={locale} />}
        </div>
        <aside className="flex flex-col gap-3.5">
          <Panel title={t("keyFigures")}>
            <ul className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-1">
              {report.headlines.map((c) => {
                const moved = verdict(c);
                return (
                  <li
                    key={c.metric_id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2.5 border-t border-line-soft py-2 first:border-t-0 first:pt-0 sm:[&:nth-child(2)]:border-t-0 sm:[&:nth-child(2)]:pt-0 lg:[&:nth-child(2)]:border-t lg:[&:nth-child(2)]:pt-2"
                  >
                    <span className="text-[0.8125rem] text-muted-foreground">
                      {names[c.metric_id] ?? c.name}
                      {c.basis === "per_round" && `, ${t("perRound")}`}
                    </span>
                    <span className="text-right text-xl leading-tight font-semibold">
                      {metric(c.session, c.unit, c.basis, locale)}
                    </span>
                    <span className="col-span-2 flex justify-between gap-2 text-xs">
                      {reference.enough && c.reference !== null ? (
                        <>
                          {/* Signed as the number moves; the word and the colour judge it. */}
                          <span className={trendClass(moved)}>
                            {deltaOf(c, locale)} {t(TREND_WORD[moved])}
                          </span>
                          <span className="text-muted-foreground">
                            {t("vsReference", {
                              value: metric(c.reference, c.unit, c.basis, locale),
                            })}
                          </span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">{t("noReference")}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </Panel>
          {report.follow_up.length > 0 && (
            <Panel title={advice("followTitle")}>
              <FollowUpList items={report.follow_up} locale={locale} />
            </Panel>
          )}
          <div id={SESSION_MATCHES_ID} className="scroll-mt-4">
            <Panel title={t("sessionMatches")}>
              <ul>
                {report.match_list.map((match) => (
                  <li key={match.id} className="border-t border-line-soft first:border-t-0">
                    <Link
                      href={`/matches/${encodeURIComponent(match.id)}`}
                      className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-2 text-sm hover:bg-muted"
                    >
                      <span className="flex items-center gap-2">
                        <span className="font-semibold">{mapName(match.map)}</span>
                        <span className="text-muted-foreground">
                          {score(match.score_a, match.score_b, match.my_team)}
                        </span>
                      </span>
                      <ResultBadge result={match.my_result} status={match.status} />
                      <span className="col-span-2 text-xs text-muted-foreground">
                        {/* The header names the mode of a session that has only one. */}
                        {mixed &&
                          matchText.has(`modes.${match.mode}`) &&
                          `${matchText(`modes.${match.mode}`)}, `}
                        {columns("kd")} {killDiff(match.my_line, locale)},{" "}
                        {columns(match.my_line?.untraded == null ? "level" : "urating")}{" "}
                        {number(match.my_line?.untraded ?? match.my_line?.level, locale, 2)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>
        </aside>
      </div>

      <Panel title={t("allMetrics")} bodyClassName="flex flex-col gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            {named.short && reference.enough
              ? `${t("metricsLead", { count: rows.length, reference: named.short })} ${t("metricsRule", { min: MIN_CASES })}`
              : t("metricsLeadNone", { count: rows.length })}
          </p>
          {rulerMissing && <p className="mt-1 text-sm text-muted-foreground">{rulerMissing}</p>}
        </div>
        {rows.some((row) => row.ruler) && named.short && (
          <RulerLegend
            title={t("rulerLegend")}
            dot={t("rulerDot")}
            median={t("rulerMedian")}
            band={t("rulerBand")}
            note={t("rulerNote", { reference: named.short })}
          />
        )}
        <MetricGaps
          families={groups}
          standout={standout}
          labels={{
            standout: t("standout"),
            worseThan: t("worseThan"),
            betterThan: t("betterThan"),
            families: t("families"),
            metric: t("metric"),
            session: t("session"),
            delta: t("delta"),
            worse: t("gapWorse"),
            better: t("gapBetter"),
            neutral: t("neutral"),
            noReference: t("noReference"),
            rare: t("rare"),
            standoutEmpty: t("standoutEmpty"),
          }}
        />
      </Panel>
    </article>
  );
}

/** The offer to receive the next report, for the channels this instance has. */
async function Offer({ notifications, locale }: { notifications: Notifications; locale: Locale }) {
  const { push, discord } = notifications;
  const t = await getTranslations("notifications");
  return (
    <NotificationsOffer
      offer={offersNotifications(notifications)}
      publicKey={push.available ? push.public_key : null}
      discordHref={discord.available ? discordLinkHref(locale) : null}
      locale={locale}
      labels={{
        title: t("offer.title"),
        lead: t("offer.lead"),
        enable: t("offer.enable"),
        working: t("push.working"),
        discord: t("offer.discord"),
        install: t("offer.install"),
        ios: t("offer.ios"),
        later: t("offer.later"),
        never: t("offer.never"),
        done: t("offer.done"),
        doneLead: t("offer.doneLead"),
        settings: t("offer.settings"),
        blocked: t("push.blocked"),
        dismissed: t("push.dismissed"),
        failed: t("push.failed"),
        refused: t("push.saveFailed"),
        offline: t("push.offline"),
      }}
    />
  );
}
