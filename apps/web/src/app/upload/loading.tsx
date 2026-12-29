// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { UploadSkeleton } from "@/components/upload/upload-skeleton";

/** Sending a demo, while the page loads: its texts, then the form and the history's place. */
export default async function UploadLoading() {
  const t = await getTranslations("upload");
  return (
    <UploadSkeleton
      title={t("title")}
      lead={t("short")}
      more={t("more")}
      file={t("file")}
      history={t("history")}
      historyHint={t("historyHint")}
    />
  );
}
