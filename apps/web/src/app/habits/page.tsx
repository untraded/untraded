// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Info, Scale, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { setTone } from "@/app/actions";
import { Choice } from "@/components/choice";
import { HabitItem, habitLabel } from "@/components/habits";
import { RulerLegend } from "@/components/position-ruler";
import { buttonVariants } from "@/components/ui/button";
import { ContextBar } from "@/components/ui/context-bar";
import { Panel } from "@/components/ui/panel";
import { type Locale, pickTone, TONE_COOKIE, TONES } from "@/i18n/locale";
import { findHabits, findMatches, getHabits, type MatchSummary } from "@/lib/api";
import { cn } from "@/lib/cn";
import { number } from "@/lib/format";
import {
  aboveFellBack,
  byFamily,
  HABIT_FAMILIES,
  habitsHref,
  habitsNotice,
  pickReference,
} from "@/lib/habits";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("habits"))("title") };
}

/**
 * What the player always does over 30 days (`GET /me/habits`), against the Premier players of their
 * band or the one above: the context bar holds the window, the band and that choice; then one panel
 * per family, costliest habits first. Too few matches, no band or a band the instance does not
 * publish are said above them; with no band, only the positions (the player's own) can show.
 */
export default async function Habits({
  searchParams,
}: {
  searchParams: Promise<{ reference?: string }>;
}) {
  const asked = pickReference((await searchParams).reference);
  const [report, recent, t, advice, locale, timeZone, store] = await Promise.all([
    getHabits(asked),
    findMatches(),
    getTranslations("habits"),
    getTranslations("advice"),
    getLocale(),
    getTimeZone(),
    cookies(),
  ]);
  if (!report) redirect("/");
  // "The level above" with no band published above the player's: the API compares with their own.
  // Read only when it can matter, and tolerantly: it only picks a wording.
  const fellBack =
    report.reference === "above" &&
    habitsNotice(report) === null &&
    aboveFellBack(report, await findHabits("level"));
  const tone = pickTone(store.get(TONE_COOKIE)?.value);
  const lang = locale as Locale;
  const days = report.window_days;
  const { band } = report;
  const level = t(report.reference === "above" && !fellBack ? "atAbove" : "atLevel");
  const notice = habitsNotice(report);
  const families = byFamily(report.habits);
  const placed = report.habits.some((h) => h.percentile !== null);
  const matches = new Map<string, MatchSummary>((recent?.items ?? []).map((m) => [m.id, m]));
  const n = (value: number | null) => number(value, lang);

  return (
    <>
      <ContextBar label={t("context")} wrap>
        <span className="text-[0.8125rem] tabular-nums">
          <span className="font-semibold">{t("window", { matches: report.matches, days })}</span>
          <span className="text-muted-foreground">
            {" · "}
            {t("compared", { count: report.compared_matches })}
          </span>
        </span>
        <span className="text-[0.8125rem] tabular-nums">
          {band.low !== null && band.high !== null ? (
            <>
              <span className="font-semibold">
                {t("band", { low: n(band.low), high: n(band.high) })}
              </span>
              {band.source && (
                <span className="text-muted-foreground">
                  {" · "}
                  {t(`bandSource.${band.source}`)}
                </span>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">{t("noBand")}</span>
          )}
        </span>
        {/* Without a band, there is no level to choose between. */}
        {band.low !== null && (
          <nav
            aria-label={t("referenceChoice")}
            className="inline-flex shrink-0 overflow-hidden rounded-sm border border-border"
          >
            {(["level", "above"] as const).map((r) => (
              <Link
                key={r}
                href={habitsHref(r)}
                aria-current={r === report.reference ? "page" : undefined}
                className={cn(
                  "flex h-8 items-center border-l border-border px-3 text-[0.8125rem] first:border-l-0 hover:bg-muted focus-visible:outline-offset-[-2px] xl:h-7 xl:px-2.5 xl:text-xs",
                  r === report.reference &&
                    "bg-highlight-soft font-semibold hover:bg-highlight-soft",
                )}
              >
                {t(`references.${r}`)}
              </Link>
            ))}
          </nav>
        )}
      </ContextBar>
      <section className="flex flex-col gap-4">
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
            <p className="max-w-prose text-sm text-muted-foreground">{t("lead", { days })}</p>
            {band.used_low !== null && band.used_high !== null && band.players !== null && (
              <p className="flex max-w-[78ch] gap-2.5 text-sm text-muted-foreground">
                <Scale aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>
                  {t("referenceLine", {
                    low: n(band.used_low),
                    high: n(band.used_high),
                    players: band.players,
                  })}
                </span>
              </p>
            )}
          </div>
          {notice !== "too_few" && report.habits.length > 0 && (
            <Choice
              action={setTone}
              name="tone"
              label={advice("tone")}
              value={tone}
              options={TONES.map((option) => ({ value: option, label: advice(option) }))}
            />
          )}
        </header>

        {notice === "too_few" ? (
          <Notice title={t("notice.tooFewTitle")}>
            {t("notice.tooFew", {
              missing: report.min_matches - report.matches,
              days,
              matches: report.matches,
              min: report.min_matches,
            })}
          </Notice>
        ) : (
          <>
            {notice === "no_band" && (
              <Notice title={t("notice.noBandTitle")}>
                <span className="flex flex-col items-start gap-2.5">
                  <span>{t("notice.noBand")}</span>
                  <Link
                    href="/settings#habits"
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                  >
                    {t("notice.noBandLink")}
                  </Link>
                </span>
              </Notice>
            )}
            {notice === "unpublished" && band.low !== null && band.high !== null && (
              <Notice title={t("notice.unpublishedTitle")}>
                {t("notice.unpublished", { low: n(band.low), high: n(band.high) })}
              </Notice>
            )}
            {notice === "too_few_compared" && (
              <Notice title={t("notice.tooFewComparedTitle")}>
                {t("notice.tooFewCompared", {
                  missing: report.min_matches - report.compared_matches,
                  days,
                  compared: report.compared_matches,
                  min: report.min_matches,
                })}
              </Notice>
            )}
            {fellBack && notice === null && (
              <p className="max-w-[78ch] text-sm text-muted-foreground">
                {t("notice.noBandAbove")}
              </p>
            )}
            {report.habits.length === 0 ? (
              // Nothing stands out only when everything could be compared: otherwise the notice
              // above says what is missing.
              notice === null && (
                <div className="flex max-w-[78ch] gap-3 rounded-lg border border-border bg-card px-3.5 py-3 text-sm">
                  <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-win" />
                  <div>
                    <p className="font-semibold">{t("noneTitle", { days })}</p>
                    <p className="text-muted-foreground">{t("none")}</p>
                  </div>
                </div>
              )
            ) : (
              <>
                {placed && (
                  <RulerLegend
                    title={t("legend.title")}
                    dot={t("legend.dot")}
                    median={t("legend.median")}
                    band={t("legend.band")}
                    note={t("legend.note")}
                  />
                )}
                {HABIT_FAMILIES.map((family) => {
                  const habits = families[family];
                  // Without a band, the families compared with the level have nothing to say:
                  // the notice above says why, and only the positions show.
                  if (habits.length === 0 && notice !== null && family !== "positions") {
                    return null;
                  }
                  return (
                    <Panel
                      key={family}
                      title={t(`families.${family}`)}
                      aside={habits.length > 0 && t("familyCount", { count: habits.length })}
                      flush
                    >
                      {family === "positions" && (
                        <p className="border-b border-line-soft px-4 py-2 text-[0.8125rem] text-muted-foreground sm:px-5">
                          {t("positionsNote")}
                        </p>
                      )}
                      {habits.length === 0 ? (
                        <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">
                          {t("familyEmpty")}
                        </p>
                      ) : (
                        <ul className="divide-y divide-line-soft">
                          {habits.map((habit) => (
                            <HabitItem
                              key={habit.id}
                              habit={habit}
                              tone={tone}
                              locale={lang}
                              timeZone={timeZone}
                              level={level}
                              days={days}
                              matches={matches}
                            />
                          ))}
                        </ul>
                      )}
                    </Panel>
                  );
                })}
              </>
            )}
            {report.not_enough.length > 0 && (
              <details className="max-w-[78ch] text-sm text-muted-foreground">
                <summary className="w-fit cursor-pointer rounded-sm py-1 underline decoration-dotted underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  {t("notEnough", { count: report.not_enough.length })}
                </summary>
                <ul className="mt-2 flex flex-col gap-1 rounded-lg border border-border bg-card px-3.5 py-3">
                  {report.not_enough.map((item) => (
                    <li key={item.id}>
                      <span className="text-foreground">
                        {habitLabel(t, item.id.split(":")[0] ?? item.id)}
                      </span>
                      {" · "}
                      {t(`reasons.${item.reason}`)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>
    </>
  );
}

/** A note above the habits: why some, or all, are missing. */
function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div
      role="note"
      className="flex max-w-[78ch] gap-3 rounded-lg border border-border bg-card px-3.5 py-3 text-sm"
    >
      <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex flex-col gap-0.5">
        <p className="font-semibold">{title}</p>
        <p className="text-muted-foreground">{children}</p>
      </div>
    </div>
  );
}
