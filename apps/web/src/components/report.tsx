// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { cookies } from "next/headers";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { setTone } from "@/app/actions";
import { Choice } from "@/components/choice";
import { FollowUpList } from "@/components/follow-up";
import { gapText } from "@/components/gap-text";
import { HabitBanner } from "@/components/habits";
import { KeyFigures } from "@/components/key-figures";
import { type GapRow, MetricGaps } from "@/components/metric-gaps";
import { NotificationsOffer } from "@/components/notifications/notifications-offer";
import { RulerLegend } from "@/components/position-ruler";
import { FOLLOW_UP_ID, METRICS_ID, Priorities } from "@/components/priorities";
import { describeReference, ReferenceLine, sessionModes } from "@/components/reference";
import { ResultBadge } from "@/components/result-badge";
import { SESSION_MATCHES_ID } from "@/components/session-context";
import { Fold } from "@/components/ui/fold";
import { PhoneFold } from "@/components/ui/phone-fold";
import { type Locale, pickTheme, pickTone, THEME_COOKIE, TONE_COOKIE, TONES } from "@/i18n/locale";
import { findMatch, type MatchDetail, type SessionReport } from "@/lib/api";
import { cn } from "@/lib/cn";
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
} from "@/lib/format";
import { shown } from "@/lib/hidden-metrics";
import { HIT } from "@/lib/hit";
import { judge } from "@/lib/judge";
import { metricName } from "@/lib/metric-docs-files";
import { discordLinkHref, type Notifications, offersNotifications } from "@/lib/notifications";
import { MIN_SPREAD_MATCHES } from "@/lib/position";
import { whoOf } from "@/lib/reference";

const FAMILIES = ["base", "rating", "duel", "trade", "clutch", "util", "eco", "pos"];
const STANDOUT = 5;

/**
 * A session report: under a short heading, the first priority and its proof on the first screen,
 * its rounds and what to do about it, the next priorities; then the context (key figures against
 * the reference, follow-up of the previous priorities, matches) and, folded, every metric as its
 * gap to the reference. A phone also folds the follow-up and the matches. The first screen has the
 * full light of its map, all that follows the page's calm one. `back` adds the link to the session
 * list.
 */
export async function Report({
  report,
  back,
  me,
  readOnly = false,
  notifications = null,
}: {
  report: SessionReport;
  back: boolean;
  /** The player's Steam id, to find them in their proofs. */
  me: string | null;
  /** The read-only demo: the priorities take no vote. */
  readOnly?: boolean;
  /** The player's notification channels, offered under the priorities while none is set up; null
   * offers nothing. */
  notifications?: Notifications | null;
}) {
  const t = await getTranslations("sessions");
  const advice = await getTranslations("advice");
  const columns = await getTranslations("matches");
  const matchText = await getTranslations("match");
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const store = await cookies();
  const tone = pickTone(store.get(TONE_COOKIE)?.value);
  const theme = pickTheme(store.get(THEME_COOKIE)?.value);
  const { reference } = report;
  const named = await describeReference(reference, locale, report.modes);
  const modes = await sessionModes(report.modes, locale);
  const mixed = (report.modes?.length ?? 0) > 1;
  const record = { wins: report.wins, losses: report.losses, ties: report.ties };

  // The matches the evidence comes from, to draw their rounds. One that fails to load leaves its
  // evidence as a plain list of rounds rather than breaking the report.
  const findings = [...report.advice, ...(report.other_findings ?? [])];
  const ids = [...new Set(findings.flatMap((a) => a.evidence.map((e) => e.match_id)))];
  const matches = new Map<string, MatchDetail>();
  for (const match of await Promise.all(ids.map((id) => findMatch(id)))) {
    if (match) matches.set(match.id, match);
  }

  return (
    <article className="flex flex-col gap-7 sm:gap-9">
      <Priorities
        report={report}
        locale={locale}
        tone={tone}
        matches={matches}
        readOnly={readOnly}
        theme={theme}
        me={me}
        compared={{ who: whoOf(reference), sentence: named.sentence }}
        bar={
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 pointer-coarse:gap-y-3">
            {back && (
              <Link
                href="/sessions"
                className={cn("text-sm text-muted-foreground hover:text-foreground", HIT)}
              >
                ← {/* On a phone, short enough to hold on one line with the tone. */}
                <span className="sm:hidden">{t("title")}</span>
                <span className="max-sm:hidden">{t("back")}</span>
              </Link>
            )}
            {/* How every finding of the page is written. */}
            <Choice
              action={setTone}
              name="tone"
              label={advice("tone")}
              labelled
              value={tone}
              options={TONES.map((option) => ({ value: option, label: advice(option) }))}
            />
          </div>
        }
        heading={
          <header className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
            <h1 className="text-xl leading-tight font-semibold text-balance">
              {t("titleOf", { date: shortDay(report.started_at, locale, timeZone) })}
            </h1>
            <p className="flex flex-wrap gap-x-4 text-sm text-muted-foreground sm:text-[0.9375rem]">
              <span>{dateRange(report.started_at, report.ended_at, locale, timeZone)}</span>
              <span>{t("count", { matches: report.matches, rounds: report.rounds })}</span>
              {modes && <span>{modes}</span>}
              {/* The context bar says it, except on a phone, which has no bar here. */}
              <span className="font-semibold text-foreground sm:hidden">
                <span aria-hidden="true">{t("record", record)}</span>
                <span className="sr-only">{t("recordLong", record)}</span>
              </span>
            </p>
          </header>
        }
      >
        {report.top_habit && <HabitBanner habit={report.top_habit} tone={tone} locale={locale} />}
        {notifications && (
          <Offer
            notifications={notifications}
            locale={locale}
            leading={report.advice.length === 0}
          />
        )}

        <div className="grid grid-cols-1 items-start gap-x-14 gap-y-7 sm:gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <KeyFigures
            figures={report.headlines}
            enough={reference.enough}
            rounds={report.rounds}
            locale={locale}
            reference={<ReferenceLine named={named} />}
            who={whoOf(reference)}
          />
          <div className="flex min-w-0 flex-col gap-5 sm:gap-9">
            {report.follow_up.length > 0 && (
              <PhoneFold id={FOLLOW_UP_ID} title={advice("followTitle")}>
                <FollowUpList report={report} locale={locale} compact />
              </PhoneFold>
            )}
            <PhoneFold id={SESSION_MATCHES_ID} title={t("sessionMatches")}>
              <ul>
                {report.match_list.map((match) => (
                  <li key={match.id} className="border-t border-line-soft first:border-t-0">
                    <Link
                      href={`/matches/${encodeURIComponent(match.id)}`}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-2 text-sm hover:bg-muted"
                    >
                      <span className="flex items-center gap-2">
                        <span className="font-semibold">{mapName(match.map)}</span>
                        <span className="text-muted-foreground">
                          {score(match.score_a, match.score_b, match.my_team)}
                        </span>
                      </span>
                      <ResultBadge result={match.my_result} status={match.status} />
                      <span className="col-span-2 text-[0.8125rem] text-muted-foreground">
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
            </PhoneFold>
          </div>
        </div>

        <AllMetrics report={report} locale={locale} />
      </Priorities>
    </article>
  );
}

/** Every metric of the session against the reference, folded. */
async function AllMetrics({ report, locale }: { report: SessionReport; locale: Locale }) {
  const [t, families, formulas] = await Promise.all([
    getTranslations("sessions"),
    getTranslations("families"),
    getTranslations("formulas"),
  ]);
  const { reference } = report;
  const named = await describeReference(reference, locale, report.modes);
  const compared = report.metrics
    .filter((c) => shown(c.metric_id))
    .map((c) => {
      const { kind, gap: value } = compare(c, report.rounds);
      // A metric compared as a gap gets its ruler when the reference gives its landmarks.
      const { where, ...judged } = judge(c, report.rounds);
      // A signed metric reads as its difference in units, every other one as a share. The unit is
      // under the name ("per round"): not again in the gap.
      const gap = kind === "units" ? deltaOf(c, locale) : referenceGap(c, locale);
      const row: GapRow = {
        id: c.metric_id,
        name: metricName(c.metric_id, c.name, locale),
        family: families(family(c.metric_id)),
        perRound: c.basis === "per_round",
        ...(c.better === "lower" && { lower: true as const }),
        value: metric(c.session, c.unit, c.basis, locale),
        reference: metric(c.reference, c.unit, c.basis, locale),
        // What points the bar and ranks the row.
        gap: kind === "ranked" ? (shownGap(c) ?? value) : value,
        kind,
        // What a rate stands on, said when it is little: under the name if ranked, in place of the
        // gap if too few to rank.
        ...(c.cases !== null &&
          c.cases < FEW_CASES &&
          (kind === "ranked" || kind === "few") && { cases: t("casesOf", { count: c.cases }) }),
        gapText: gapText(t, gap, c.better, judged.trend),
        trend: judged.trend,
        trendWord: t(judged.word),
        ...(where && {
          where: {
            at: where.at,
            median: where.median,
            bandFrom: where.bandFrom,
            bandTo: where.bandTo,
          },
        }),
      };
      return { row, exact: value };
    });
  const rows = compared.map(({ row }) => row);
  // Why no metric has its ruler, when the reference is the reason: too few of the player's own
  // matches, or too few players at their level. Said only when some metric is compared at all.
  const judged = rows.some((row) => row.kind === "ranked" || row.kind === "units");
  const noBand = reference.enough && judged && !rows.some((row) => row.where);
  const rulerMissing =
    noBand && reference.kind === "self" && reference.matches < MIN_SPREAD_MATCHES
      ? t("rulerNeedsMatches", { min: MIN_SPREAD_MATCHES, matches: reference.matches })
      : noBand && reference.kind === "level"
        ? t("rulerNeedsPlayers")
        : null;
  // The worst first, by the gap as written, the exact one breaking ties.
  const sorted = compared
    .sort(
      (a, b) =>
        (a.row.gap ?? Number.POSITIVE_INFINITY) - (b.row.gap ?? Number.POSITIVE_INFINITY) ||
        (a.exact ?? 0) - (b.exact ?? 0),
    )
    .map(({ row }) => row);
  const groups = FAMILIES.map((key) => ({
    key,
    label: families(key),
    rows: sorted.filter((row) => family(row.id) === key),
  })).filter((group) => group.rows.length > 0);
  const ranked = sorted.filter((row) => row.kind === "ranked");
  const standout = reference.enough
    ? {
        worse: ranked.filter((row) => row.trend === "worse").slice(0, STANDOUT),
        better: ranked
          .filter((row) => row.trend === "better")
          .reverse()
          .slice(0, STANDOUT),
      }
    : null;
  const who = whoOf(reference);
  /** What a verdict compares with, in the words that follow it; without a reference, nothing does. */
  const against = (how: "than" | "norm" | "facing") => (who ? t(`against.${how}`, { who }) : "");

  return (
    <Fold id={METRICS_ID} title={t("allMetrics")} note={rows.length}>
      <div>
        <p className="text-sm text-muted-foreground">
          {named.short && reference.enough
            ? `${t("metricsLead", { count: rows.length, reference: named.short })} ${t("metricsRule", { min: MIN_CASES })}`
            : t("metricsLeadNone", { count: rows.length })}
        </p>
        {rulerMissing && <p className="mt-1 text-sm text-muted-foreground">{rulerMissing}</p>}
      </div>
      {rows.some((row) => row.where) && named.short && (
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
          worseThan: t("worseThan", { than: against("than") }),
          betterThan: t("betterThan", { than: against("than") }),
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
          perRound: t("perRound"),
          lowerBetter: t("lowerBetter"),
          // Written once for all the rows (`fill`).
          formula: formulas("open", { name: "{name}" }),
          reference: t("vsReference", { value: "{value}" }),
          than: against("than"),
          norm: against("norm"),
          facing: against("facing"),
          ruler: t("rulerLabel", {
            name: "{name}",
            value: "{value}",
            reference: "{reference}",
            zone: "{zone}",
            gap: "{gap}",
          }),
        }}
      />
    </Fold>
  );
}

/** The offer to receive the next report, for the channels this instance has. */
async function Offer({
  notifications,
  locale,
  leading,
}: {
  notifications: Notifications;
  locale: Locale;
  leading: boolean;
}) {
  const { push, discord } = notifications;
  const t = await getTranslations("notifications");
  return (
    <NotificationsOffer
      offer={offersNotifications(notifications)}
      publicKey={push.available ? push.public_key : null}
      discordHref={discord.available ? discordLinkHref(locale) : null}
      locale={locale}
      leading={leading}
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
