// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { ConsentNotice } from "@/components/consent-notice";
import { Pager } from "@/components/pager";
import { SessionRow, SessionRowsHeader } from "@/components/session-row";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { getMe, getSessions, SESSION_LIST_PAGE } from "@/lib/api";
import { byWeek, localDate, monday, shortDay } from "@/lib/format";
import { offsetParam, pageOf } from "@/lib/paging";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("sessions"))("title") };
}

/** The player's sessions by week: where each was played and what to work on after it. */
export default async function Sessions({
  searchParams,
}: {
  searchParams: Promise<{ offset?: string }>;
}) {
  const offset = offsetParam((await searchParams).offset);
  const [list, me] = await Promise.all([getSessions(offset), getMe()]);
  if (!list) redirect("/");
  const page = pageOf(list.items, offset, SESSION_LIST_PAGE);
  const t = await getTranslations("sessions");
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const thisWeek = monday(localDate(new Date().toISOString(), timeZone));
  const lastWeek = new Date(Date.parse(`${thisWeek}T00:00:00Z`) - 7 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const weekLabel = (start: string) =>
    start === thisWeek
      ? t("thisWeek")
      : start === lastWeek
        ? t("lastWeek")
        : t("weekOf", { date: shortDay(`${start}T12:00:00Z`, locale, "UTC") });
  return (
    <section className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">{t("lead")}</p>
      </header>
      <ConsentNotice me={me} kept={page.items.length > 0} />
      {page.items.length === 0 && (
        <p className="max-w-prose py-3 text-muted-foreground">
          {page.beyond ? t("noMore") : t("empty")}
        </p>
      )}
      {/* Once for every week, in sight as the list scrolls. */}
      {page.items.length > 0 && <SessionRowsHeader sticky />}
      {byWeek(page.items, timeZone).map((week) => {
        const total = (key: "wins" | "losses" | "ties") =>
          week.items.reduce((sum, s) => sum + s[key], 0);
        const summary = t("weekSummary", {
          sessions: week.items.length,
          record: t("record", {
            wins: total("wins"),
            losses: total("losses"),
            ties: total("ties"),
          }),
        });
        // The summary is read with the heading, as the week's heading said it before.
        return (
          <Panel
            key={week.monday}
            title={
              <>
                {weekLabel(week.monday)}
                <span className="sr-only">, {summary}</span>
              </>
            }
            aside={<span aria-hidden="true">{summary}</span>}
            flush
          >
            <ul>
              {week.items.map((session) => (
                <SessionRow key={session.id} session={session} />
              ))}
            </ul>
          </Panel>
        );
      })}
      <Pager
        page={page}
        base="/sessions"
        offset={offset}
        size={SESSION_LIST_PAGE}
        label={t("pages")}
        newer={t("newer")}
        older={t("older")}
        range={page.range && t("pageOf", page.range)}
      />
    </section>
  );
}
