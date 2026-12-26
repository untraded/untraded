// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { Me } from "@/lib/api";
import { consentGap } from "@/lib/onboarding";

/** On the pages a player opens without going through the home page, which leads to the consent by
 * itself: the extension's button (up to 0.2) opens their matches. Nothing when they agree. */
export async function ConsentNotice({ me }: { me: Me | null }) {
  const gap = me && consentGap(me);
  if (!gap) return null;
  const t = await getTranslations("consentNotice");
  return (
    <p className="rounded border border-border bg-card px-4 py-3 text-sm">
      {t(gap)}{" "}
      <Link href="/welcome" className="text-link underline underline-offset-3">
        {t(`${gap}Link`)}
      </Link>
    </p>
  );
}
