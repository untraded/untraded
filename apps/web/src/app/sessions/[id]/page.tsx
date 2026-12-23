// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Report } from "@/components/report";
import { SessionContext } from "@/components/session-context";
import { findNotifications, getMe, getSession } from "@/lib/api";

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
      <SessionContext report={report} />
      <Report
        report={report}
        back
        readOnly={Boolean(me?.demo)}
        notifications={me?.demo ? null : notifications}
      />
    </>
  );
}
