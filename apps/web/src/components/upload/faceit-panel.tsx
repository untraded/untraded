// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { PanelSkeleton, RowsSkeleton, SkeletonLine } from "@/components/skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { FaceitList } from "@/components/upload/faceit-list";
import type { Locale } from "@/i18n/locale";
import type { UploadList } from "@/lib/api";
import type { PluralLabel } from "@/lib/format";

const REFUSALS = ["off", "consent", "quota", "busy", "disk_full"] as const;

/**
 * The FACEIT matches to import, at the top of the upload page. Linking the extension comes first:
 * FACEIT is not asked anything until then.
 */
export async function FaceitPanel({ linked, uploads }: { linked: boolean; uploads: UploadList }) {
  const [t, locale, timeZone] = await Promise.all([
    getTranslations("faceit"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  return (
    <section id="faceit" aria-label={t("title")} className="scroll-mt-16">
      {linked ? (
        <FaceitList
          said={uploads.refusal}
          uploads={[
            uploads.refusal,
            ...uploads.items.map((item) => `${item.upload_id}:${item.state}`),
          ].join()}
          locale={locale}
          timeZone={timeZone}
          labels={{
            title: t("title"),
            loading: t("loading"),
            how: t("howLinked"),
            nothing: t("nothing"),
            answers: {
              off: t("answers.off"),
              not_found: t("answers.not_found"),
              unavailable: t("answers.unavailable"),
            },
            refusals: Object.fromEntries(REFUSALS.map((key) => [key, t(`refusals.${key}`)])),
            otherRefusal: t("refusals.other"),
            openSettings: t("openSettings"),
            retry: t("retry"),
            open: t("open"),
            openLabel: t.raw("openLabel") as string,
            count: t.raw("count") as PluralLabel,
            more: t.raw("more") as PluralLabel,
            mapsLeft: t.raw("mapsLeft") as PluralLabel,
          }}
          skeleton={
            <PanelSkeleton title={t("title")} flush>
              <div className="border-b border-line-soft px-3.5 py-3">
                <SkeletonLine className="text-sm" width="w-full max-w-prose" />
                <SkeletonLine className="text-sm" width="w-64 max-w-full" />
              </div>
              <RowsSkeleton rows={4} />
            </PanelSkeleton>
          }
        />
      ) : (
        <Panel title={t("title")} bodyClassName="flex flex-col items-start gap-2.5">
          <p className="max-w-prose text-sm text-muted-foreground">{t("how")}</p>
          <Link href="/settings#extension" className={buttonVariants()}>
            {t("setUp")}
          </Link>
        </Panel>
      )}
    </section>
  );
}
