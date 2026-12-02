// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { UploadSkeleton } from "@/components/upload/upload-skeleton";

/** Sending a demo for the team, while the page loads: as the player's own upload page. */
export default async function TeamUploadLoading() {
  const [t, solo] = await Promise.all([getTranslations("teamUpload"), getTranslations("upload")]);
  return (
    <UploadSkeleton
      title={t("title")}
      lead={t("lead")}
      file={solo("file")}
      fileHint={t("rule")}
      history={t("history")}
      historyHint={solo("historyHint")}
    />
  );
}
