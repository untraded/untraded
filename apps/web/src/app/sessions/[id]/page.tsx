// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Climate } from "@/components/climate";
import { Report } from "@/components/report";
import { SessionContext } from "@/components/session-context";
import { RefreshWhile } from "@/components/upload/refresh-while";
import { findNotifications, getMe, getSession } from "@/lib/api";
import { sessionMap } from "@/lib/report";

type Params = { params: Promise<{ id: string }> };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("sessions"))("title") };
}

export default async function SessionPage({ params }: Params) {
  const [report, me, notifications] = await Promise.all([
    getSession((await params).id),
    getMe(),
    findNotifications(),
  ]);
  if (!report) redirect("/");
  return (
    <>
      <Climate map={sessionMap(report)} />
      <SessionContext report={report} />
      {/* The report is computed again once its FACEIT level is known: its priorities then show. A
          match that joins the session may give it another address: the page then stays as it is. */}
      <RefreshWhile
        active={report.reference.level_pending === true}
        seconds={20}
        minutes={60}
        path={`/sessions/${report.id}`}
      />
      <Report
        report={report}
        back
        me={me?.steam_id ?? null}
        readOnly={Boolean(me?.demo)}
        notifications={me?.demo ? null : notifications}
      />
    </>
  );
}
