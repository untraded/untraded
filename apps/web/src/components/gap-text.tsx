// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { getTranslations } from "next-intl/server";
import type { Comparison } from "@/lib/api";
import { gapWords, type Trend } from "@/lib/format";

/** A signed gap as it is read beside a ruler: "0.05 too high", "4 pts higher", "0.05 lower". */
export function gapText(
  t: Awaited<ReturnType<typeof getTranslations<"sessions">>>,
  gap: string,
  better: Comparison["better"],
  judged: Trend,
): string {
  const words = gapWords(gap, better, judged);
  return words ? t(`gapSaid.${words.way}`, { gap: words.size }) : gap;
}

/** What a figure is counted in, and that less of it is better: under its name, wherever it is
 * compared. A phone may break it between the two. */
export function FigureNote({
  notes,
  className,
}: {
  notes: (string | false)[];
  className?: string;
}) {
  const said = notes.filter((note) => note !== false);
  return said.length === 0 ? null : (
    <span className={className}>
      {said.map((note, i) => (
        <span key={note}>
          <span className="whitespace-nowrap">
            {note}
            {i < said.length - 1 && ","}
          </span>{" "}
        </span>
      ))}
    </span>
  );
}
