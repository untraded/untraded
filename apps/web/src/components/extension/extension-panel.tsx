// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { ExtensionLink } from "@/components/extension/extension-link";
import { setUpLabels } from "@/components/extension/setup-labels";
import { SetUpSkeleton } from "@/components/extension/setup-skeleton";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { ExtensionState, UploadList } from "@/lib/api";
import { LINK_ERRORS, type LinkError, safeInstall } from "@/lib/extension";
import { dateTime } from "@/lib/format";

/**
 * The FACEIT extension, in the settings and in a new player's first steps: whether it is in this
 * browser, or how to do without, and its link to the account. Nothing where the instance does not take its links, unless an extension is still
 * linked: then why it stopped, and unlinking it. The read-only demo sees it disabled.
 */
export async function ExtensionPanel({
  extension,
  demo,
  uploads,
  title,
  alone = false,
}: {
  extension: ExtensionState | null;
  demo: boolean;
  /** What this server takes as files; `null` when the API did not say. */
  uploads: UploadList | null;
  /** The panel's title, where it is one step among others. */
  title?: string;
  /** The page holds no other form: it may reload by itself (`reloadsOnReturn`). */
  alone?: boolean;
}) {
  if (!extension || (!extension.enabled && (demo || !extension.linked_at))) return null;
  const [t, d, setUp, locale, timeZone] = await Promise.all([
    getTranslations("extension"),
    getTranslations("demo"),
    setUpLabels(uploads),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const { linked_at, last_used_at } = extension;
  const status = !linked_at
    ? t("notLinked")
    : last_used_at
      ? t("linkedUsed", {
          since: dateTime(linked_at, locale, timeZone),
          used: dateTime(last_used_at, locale, timeZone),
        })
      : t("linkedUnused", { since: dateTime(linked_at, locale, timeZone) });
  const uploadsOff = uploads?.refusal === "off";
  const install = safeInstall(extension.install);
  const intro = (
    <div className="flex max-w-prose flex-col gap-1.5 px-3.5 py-3 text-sm text-muted-foreground">
      <p>{t("lead")}</p>
      <p className="text-[0.8125rem]">{t("asks")}</p>
    </div>
  );
  return (
    <section id="extension" aria-label={title ?? t("title")} className="scroll-mt-16">
      <Panel title={title ?? t("title")} flush>
        {demo ? (
          <>
            {intro}
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3">
              <p className="text-[0.8125rem] text-muted-foreground">{d("uploadAvailable")}</p>
              <Button type="button" variant="outline" disabled>
                {t("link")}
              </Button>
            </div>
          </>
        ) : (
          <ExtensionLink
            enabled={extension.enabled}
            linked={linked_at !== null}
            used={linked_at !== null && last_used_at !== null}
            status={status}
            install={install}
            uploadsOff={uploadsOff}
            intro={intro}
            privacy={t("asks")}
            skeleton={<SetUpSkeleton install={install} uploadsOff={uploadsOff} />}
            alone={alone}
            labels={{
              browser: t("browser"),
              checking: t("checking"),
              found: t("found"),
              foundVersion: t.raw("foundVersion") as string,
              absent: t("absent"),
              absentUsed: t("absentUsed"),
              absentSite: t("absentSite"),
              byHand: t("byHand"),
              byHandLead: t("byHandLead"),
              reload: t("reload"),
              installFor: t.raw("installFor") as string,
              installOther: t.raw("installOther") as string,
              newTab: t("newTab"),
              account: t("account"),
              off: t("off"),
              notLinked: t("notLinked"),
              linkHint: t("linkHint"),
              justLinked: t("justLinked"),
              codeWaiting: t("codeWaiting"),
              link: t("link"),
              getCode: t("getCode"),
              relink: t("relink"),
              relinkAsk: t("relinkAsk"),
              relinkYes: t("relinkYes"),
              codeAsk: t("codeAsk"),
              codeYes: t("codeYes"),
              unlink: t("unlink"),
              unlinkAsk: t("unlinkAsk"),
              unlinkYes: t("unlinkYes"),
              cancel: t("cancel"),
              working: t("working"),
              linkedNow: t("linkedNow"),
              codeReady: t("codeReady"),
              notTaken: t("notTaken"),
              unlinked: t("unlinked"),
              seeMatches: t("seeMatches"),
              otherBrowser: t("otherBrowser"),
              codeFold: t("codeFold"),
              codeFoldHint: t("codeFoldHint"),
              codeHint: t("codeHint"),
              address: t("address"),
              code: t("code"),
              copyAddress: t("copyAddress"),
              copyCode: t("copyCode"),
              copied: t("copied"),
              copyByHand: t("copyByHand"),
              showCode: t("showCode"),
              hideCode: t("hideCode"),
              ...setUp,
              errors: Object.fromEntries(
                LINK_ERRORS.map((key) => [key, t(`errors.${key}`)]),
              ) as Record<LinkError, string>,
            }}
          />
        )}
      </Panel>
    </section>
  );
}
