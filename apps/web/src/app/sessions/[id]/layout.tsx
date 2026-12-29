// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { getSession } from "@/lib/api";
import { firstPicture } from "@/lib/first-picture";
import { pictureMap } from "@/lib/report";

/** Around a report and its loading state, to ask for its first picture early: on a phone too, where
 * it is the largest thing of the first screen. */
export default async function SessionLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  await firstPicture(async () => {
    const report = await getSession((await params).id);
    return report && pictureMap(report);
  });
  return children;
}
