// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { ResultMark } from "@/components/round-mark";
import type { MatchStatus, Result } from "@/lib/api";

/** A match's result, its square and its word; or its status, before the analysis ends. */
export async function ResultBadge({
  result,
  status,
}: {
  result: Result | null;
  status: MatchStatus;
}) {
  if (status !== "ready" || !result) {
    const t = await getTranslations("status");
    return <span className="text-[0.8125rem] text-muted-foreground">{t(status)}</span>;
  }
  const t = await getTranslations("result");
  return (
    <span className="inline-flex items-center gap-1.5 text-[0.8125rem] font-medium whitespace-nowrap text-foreground">
      <ResultMark result={result} />
      {t(result)}
    </span>
  );
}
