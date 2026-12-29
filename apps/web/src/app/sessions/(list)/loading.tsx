// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { SessionRowSkeleton, SessionRowsHeader } from "@/components/session-row";
import { Loading, SkeletonLine, slots } from "@/components/skeleton";
import { PANEL_HEAD, PANEL_TITLE } from "@/components/ui/panel";

/** Rows of the two weeks drawn while loading. */
const WEEKS = [2, 3];

/**
 * The session list while it loads: the title and its lead, then weeks as panels (a band with the
 * week and its summary, then rows). A row is the day and hours, the record and maps on one
 * line, then the four key figures: stacked on a phone, in columns from `xl`, as on the page.
 */
export default async function SessionsLoading() {
  const t = await getTranslations("sessions");
  return (
    <Loading className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">{t("lead")}</p>
      </div>
      <SessionRowsHeader sticky />
      {WEEKS.map((rows) => (
        <div key={rows}>
          <div className={PANEL_HEAD}>
            <SkeletonLine className={PANEL_TITLE} width="w-28" />
            <SkeletonLine className="text-[0.8125rem]" width="w-32" />
          </div>
          <div>
            {slots(rows).map((i) => (
              <SessionRowSkeleton key={i} />
            ))}
          </div>
        </div>
      ))}
    </Loading>
  );
}
