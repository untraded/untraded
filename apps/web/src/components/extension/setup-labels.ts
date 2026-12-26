// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getLocale, getTranslations } from "next-intl/server";
import type { ImportWaysLabels } from "@/components/extension/import-ways";
import type { SendLinkLabels } from "@/components/extension/send-link";
import type { Locale } from "@/i18n/locale";
import type { UploadList } from "@/lib/api";
import { REFERENCE } from "@/lib/first-report";
import { bytes } from "@/lib/format";
import { formClosed } from "@/lib/upload";

/** The texts of what to do where the extension cannot be installed (`ImportWays`, `SendLink`), for
 * every page that says it. `uploads` says how large a file this server
 * takes, and why it would take none now. */
export async function setUpLabels(
  uploads: Pick<UploadList, "max_bytes" | "refusal"> | null,
): Promise<{
  ways: ImportWaysLabels;
  computer: SendLinkLabels;
}> {
  const [t, u, locale] = await Promise.all([
    getTranslations("extension"),
    getTranslations("upload"),
    getLocale() as Promise<Locale>,
  ]);
  const raw = (key: Parameters<typeof t.raw>[0]) => t.raw(key) as string;
  const closed = formClosed(uploads?.refusal);
  return {
    ways: {
      closed: closed && {
        text: `${u(`refusals.${closed}.title`)}. ${u(`refusals.${closed}.text`)}`,
        openSettings: closed === "consent" ? u("openSettings") : null,
      },
      file: raw("ways.file"),
      fileSteps: {
        watch: t("ways.fileSteps.watch"),
        keep: t("ways.fileSteps.keep"),
        send: t("ways.fileSteps.send", { need: REFERENCE.matches }),
      },
      openFaceit: t("ways.openFaceit"),
      newTab: t("newTab"),
      limits: uploads && t("ways.limits", { max: bytes(uploads.max_bytes, locale) }),
      sendDemos: t("ways.sendDemos"),
      exists: raw("ways.exists"),
      thisBrowser: t("ways.thisBrowser"),
      noInstall: t("noInstall"),
      used: t("ways.used"),
      extensionLead: t("ways.extensionLead"),
      extensionSteps: {
        get: raw("ways.extensionSteps.get"),
        open: raw("ways.extensionSteps.open"),
        install: raw("ways.extensionSteps.install"),
      },
      installFor: raw("installFor"),
      address: raw("ways.address"),
      copy: t("copyAddress"),
      copied: t("copied"),
      copyByHand: t("copyByHand"),
    },
    computer: {
      title: t("computer.title"),
      lead: t("computer.lead"),
      share: t("computer.share"),
      copy: t("computer.copy"),
      copied: t("computer.copied"),
      byHand: t("computer.byHand"),
    },
  };
}
