// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { CopyLinkLabels } from "@/components/teams/copy-link";

/** The names of the field that copies a team's own address, from the messages of `teams`. */
export function addressLabels(
  t: (key: "pending.address" | "pending.copyAddress" | "copied") => string,
): CopyLinkLabels {
  return { link: t("pending.address"), copy: t("pending.copyAddress"), copied: t("copied") };
}
