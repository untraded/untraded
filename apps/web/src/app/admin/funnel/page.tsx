// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AdminHeader } from "@/components/admin/admin-header";
import { FunnelSteps } from "@/components/admin/funnel-steps";
import { FilterLinks } from "@/components/filter-links";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { groups, PERIODS, readPeriod, share } from "@/lib/admin-funnel";
import { adminOnlyMetadata } from "@/lib/admin-metadata";
import { getAdminFunnel, getMe } from "@/lib/api";
import { day, number, percent } from "@/lib/format";

type Params = { searchParams: Promise<{ days?: string | string[] }> };

export async function generateMetadata(): Promise<Metadata> {
  return adminOnlyMetadata(async () => (await getTranslations("admin.funnel"))("tab"));
}

/**
 * Where players stop between the landing page and coming back, over 7, 30 or 90 days: the visits
 * (totals of the day, nobody behind them), then the accounts made in the period and how far they
 * have come, then who came back among those old enough. Numbers only, and what they do not say is
 * written beside them. A player who is not an admin gets the 404.
 */
export default async function AdminFunnel({ searchParams }: Params) {
  const me = await getMe();
  if (!me) redirect("/");
  if (!me.admin) notFound();
  const period = readPeriod((await searchParams).days);
  const [funnel, t, locale] = await Promise.all([
    getAdminFunnel(period),
    getTranslations("admin.funnel"),
    getLocale() as Promise<Locale>,
  ]);
  if (!funnel) redirect("/");
  const { visits, accounts } = groups(funnel.steps);
  const { returned, counted_since: counted } = funnel;
  const compared = accounts[0] && share(accounts[0].reached, accounts[0].of);
  // Turned off, and nothing counted in the period: a sentence, not rows without a number.
  const shown = visits.some((step) => step.count !== null);
  const back = returned && share(returned.seen_again, returned.accounts);
  const lead = "border-b border-line-soft px-3.5 py-2 text-xs text-muted-foreground";
  return (
    <>
      <AdminHeader current="funnel">
        <FilterLinks
          label={t("period")}
          choices={PERIODS.map((days) => ({
            key: String(days),
            label: t("days", { days }),
            href: `/admin/funnel?days=${days}`,
            current: days === period,
          }))}
        />
      </AdminHeader>
      <div className="flex flex-col gap-4">
        <Panel title={t("visitsTitle")} aside={t("visitsNote")} flush>
          <div className={lead}>
            <p className="max-w-prose">
              {!funnel.counting
                ? t(shown ? "countingStopped" : "countingOff")
                : counted === null
                  ? t("countedNone")
                  : t(counted > funnel.since ? "countedPart" : "countedSince", {
                      date: day(counted, locale),
                    })}
            </p>
            {shown && <p className="mt-1 max-w-prose">{t("visitsLead")}</p>}
            {funnel.full_days > 0 && (
              <p className="mt-1 max-w-prose font-semibold text-foreground">
                {t("fullDays", {
                  count: funnel.full_days,
                  limit: number(funnel.daily_limit, locale),
                })}
              </p>
            )}
          </div>
          {shown && (
            <FunnelSteps
              steps={visits}
              notes={{
                demo: t("notes.demo"),
                steam: t("notes.steam"),
                back: funnel.known > 0 && t("notes.back", { count: funnel.known }),
              }}
            />
          )}
        </Panel>
        <Panel
          title={t("accountsTitle")}
          aside={t("accountsNote", { date: day(funnel.since, locale) })}
          flush
        >
          <div className={lead}>
            <p className="max-w-prose">
              {t("accountsLead")}
              {compared && ` ${t("accountsCompared")}`}
            </p>
          </div>
          <FunnelSteps
            steps={accounts}
            notes={{
              account: funnel.requests > 0 && t("notes.requests", { count: funnel.requests }),
              source: t("notes.source"),
            }}
          />
        </Panel>
        <Panel
          title={t("returnedTitle")}
          aside={
            returned &&
            t("returnedNote", {
              since: day(returned.since, locale),
              until: day(returned.until, locale),
            })
          }
          bodyClassName="text-sm"
        >
          {!returned ? (
            <p className="max-w-prose">{t("returnedOff")}</p>
          ) : (
            <>
              {back ? (
                <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="text-xl font-semibold tabular-nums">
                    {t("share", {
                      reached: number(back.reached, locale),
                      of: number(back.of, locale),
                    })}
                  </span>
                  <span className="tabular-nums">{percent(back.value, locale)}</span>
                  {back.few && <span className="text-xs text-muted-foreground">{t("few")}</span>}
                </p>
              ) : (
                <p>{t("returnedNone")}</p>
              )}
              {back && <p className="mt-1 max-w-prose">{t("returnedWhat")}</p>}
              {returned.seen_again > returned.first_week && (
                <p className="mt-1 max-w-prose">
                  {t("returnedWeek", {
                    sure: number(returned.first_week, locale),
                    seen: number(returned.seen_again, locale),
                  })}
                </p>
              )}
              <p className="mt-1 max-w-prose text-xs text-muted-foreground">{t("returnedRule")}</p>
            </>
          )}
        </Panel>
      </div>
    </>
  );
}
