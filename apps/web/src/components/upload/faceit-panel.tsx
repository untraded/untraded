// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { setUpLabels } from "@/components/extension/setup-labels";
import { SetUpSkeleton } from "@/components/extension/setup-skeleton";
import { PanelSkeleton, RowsSkeleton, SkeletonLine } from "@/components/skeleton";
import { Panel } from "@/components/ui/panel";
import { FaceitList } from "@/components/upload/faceit-list";
import { FaceitSetUp } from "@/components/upload/faceit-set-up";
import type { Locale } from "@/i18n/locale";
import type { ExtensionState, UploadList } from "@/lib/api";
import { START_COUNT, safeInstall } from "@/lib/extension";
import type { PluralLabel } from "@/lib/format";

const REFUSALS = ["off", "consent", "quota", "busy", "disk_full"] as const;

/**
 * The FACEIT matches to import, at the top of the upload page. Linking the extension comes first:
 * FACEIT is not asked anything until then.
 */
export async function FaceitPanel({
  extension,
  uploads,
  secondary,
  account,
}: {
  extension: ExtensionState;
  uploads: UploadList;
  /** The form for files is what the player came for. */
  secondary: boolean;
  /** The name of the account signed in. */
  account: string;
}) {
  const [t, link, setUp, locale, timeZone] = await Promise.all([
    getTranslations("faceit"),
    getTranslations("extension"),
    setUpLabels(uploads),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const install = safeInstall(extension.install);
  const uploadsOff = uploads.refusal === "off";
  return (
    <section id="faceit" aria-label={t("title")} className="scroll-mt-16">
      {extension.linked_at ? (
        <FaceitList
          said={uploads.refusal}
          install={install}
          uploadsOff={uploadsOff}
          secondary={secondary}
          mark={extension.link_mark ?? null}
          uploads={[
            uploads.refusal,
            ...uploads.items.map((item) => `${item.upload_id}:${item.state}`),
          ].join()}
          locale={locale}
          timeZone={timeZone}
          labels={{
            title: t("title"),
            loading: t("loading"),
            steps: {
              computer: t("steps.computer"),
              chromium: t("steps.chromium"),
              firefox: t("steps.firefox"),
              start: t("steps.start"),
              watch: t("steps.watch"),
            },
            start: {
              next: t("start.next"),
              recent: t("start.recent", { count: START_COUNT }),
              shows: t("start.shows"),
              button: t("start.button"),
              account: t("start.account", { name: account }),
              working: t("start.working"),
              started: t("start.started"),
              resume: t("start.resume"),
              unlinked: t("start.unlinked", { button: link("relink") }),
              link: t("link"),
              private: t("start.private"),
              soon: t("start.soon"),
              stale: t("start.stale"),
              failed: t("start.failed"),
              failedAlone: t("start.failedAlone"),
            },
            links: t("links"),
            absent: t("absent"),
            absentFile: t("absentFile"),
            setUp: t("setUp"),
            allSteps: t("allSteps"),
            // Right after an import, "no new match" would read as nothing came.
            nothing: uploads.items.some((item) => item.mode === "faceit")
              ? t("nothingLeft")
              : t("nothing"),
            nothingLeft: t("nothingLeft"),
            noList: t("noList"),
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
          stepsSkeleton={
            <div className="w-full">
              <SkeletonLine className="text-sm" width="w-full max-w-prose" />
              <SkeletonLine className="text-sm" width="w-64 max-w-full" />
              <SkeletonLine className="text-sm" width="w-full max-w-prose" />
            </div>
          }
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
        <Panel title={t("title")} flush>
          <FaceitSetUp
            install={install}
            uploadsOff={uploadsOff}
            skeleton={<SetUpSkeleton install={install} uploadsOff={uploadsOff} />}
            labels={{ how: t("how"), setUp: t("setUp"), link: t("link"), ...setUp }}
          />
        </Panel>
      )}
    </section>
  );
}
