// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { useState } from "react";
import { FigureNote } from "@/components/gap-text";
import { Judged } from "@/components/judged";
import { PositionRuler } from "@/components/position-ruler";
import { cn } from "@/lib/cn";
import type { GapKind, Trend } from "@/lib/format";
import type { Position } from "@/lib/position";

/** One metric, already formatted on the server. `gap` is oriented (positive = better) and only
 * points the bar; `gapText` says which way the number went. The report has some eighty of them, sent
 * whole while they are folded: what a sentence of `labels` can say is not in it. */
export interface GapRow {
  id: string;
  name: string;
  family: string;
  perRound: boolean;
  /** Less of it is better. */
  lower?: true;
  value: string;
  reference: string;
  gap: number | null;
  /** How it compares: only `ranked` rows have a % gap and a bar (see `compare()`). */
  kind: GapKind;
  /** What a rate stands on, when it is little ("over 7 cases"); `null` otherwise. */
  cases?: string;
  gapText: string;
  trend: Trend;
  /** The word of `trend` ("better", "worse", "stable"), shown with the gap: the sign does not
   * judge, and the colour is not enough. */
  trendWord: string;
  /** Its place on the graduated ruler; without it, the gap bar. */
  where?: Pick<Position, "at" | "median" | "bandFrom" | "bandTo">;
}

/** Writes `values` in a sentence of the catalog, whose arguments were left as `{name}`. */
export const fill = (sentence: string, values: Record<string, string>) =>
  sentence.replace(/\{(\w+)\}/g, (left, name: string) => values[name] ?? left);

/**
 * Every metric of the session as its gap to the reference: a bar from the reference, to the right
 * when better whatever way the metric runs. First what stands out (the largest gaps both ways),
 * then one family at a time.
 */
export function MetricGaps({
  families,
  standout,
  labels,
}: {
  families: { key: string; label: string; rows: GapRow[] }[];
  /** `null` without a reference: there is nothing to rank. */
  standout: { worse: GapRow[]; better: GapRow[] } | null;
  labels: {
    standout: string;
    worseThan: string;
    betterThan: string;
    families: string;
    metric: string;
    session: string;
    delta: string;
    worse: string;
    better: string;
    neutral: string;
    noReference: string;
    rare: string;
    standoutEmpty: string;
    perRound: string;
    lowerBetter: string;
    /** Sentences for `fill`: the link to the formula (`name`), the reference under a value
     * (`value`) and all that the ruler shows. */
    formula: string;
    reference: string;
    /** What each verdict compares with, after its word ("than FACEIT players"): better or worse,
     * in line on a ruler, stable without one. */
    than: string;
    norm: string;
    facing: string;
    ruler: string;
  };
}) {
  const [shown, setShown] = useState(standout ? "standout" : (families[0]?.key ?? ""));
  const chip =
    "inline-flex h-8 items-center gap-1.5 border border-border bg-card px-3 text-[0.8125rem] text-muted-foreground hover:text-foreground aria-pressed:border-highlight-soft aria-pressed:bg-highlight-soft aria-pressed:font-semibold aria-pressed:text-foreground pointer-coarse:h-11";
  const family = families.find((f) => f.key === shown);
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="m-0 flex flex-wrap gap-1.5 border-0 p-0">
        <legend className="sr-only">{labels.families}</legend>
        {standout && (
          <button
            type="button"
            className={chip}
            aria-pressed={shown === "standout"}
            onClick={() => setShown("standout")}
          >
            {labels.standout}
          </button>
        )}
        {families.map((f) => (
          <button
            key={f.key}
            type="button"
            className={chip}
            aria-pressed={shown === f.key}
            onClick={() => setShown(f.key)}
          >
            {f.label}
            <span className="text-[0.8125rem]">{f.rows.length}</span>
          </button>
        ))}
      </fieldset>
      {shown === "standout" && standout ? (
        standout.worse.length + standout.better.length === 0 ? (
          <p className="max-w-prose py-3 text-muted-foreground">{labels.standoutEmpty}</p>
        ) : (
          <>
            {standout.worse.length > 0 && (
              <Group title={labels.worseThan} rows={standout.worse} labels={labels} withFamily />
            )}
            {standout.better.length > 0 && (
              <Group title={labels.betterThan} rows={standout.better} labels={labels} withFamily />
            )}
          </>
        )
      ) : (
        family && <Group rows={family.rows} labels={labels} compare={standout !== null} />
      )}
    </div>
  );
}

function Group({
  title,
  rows,
  labels,
  withFamily = false,
  compare = true,
}: {
  title?: string;
  rows: GapRow[];
  labels: Parameters<typeof MetricGaps>[0]["labels"];
  withFamily?: boolean;
  compare?: boolean;
}) {
  // A group with a ruler gives the scale and the verdict more room; one without keeps its layout.
  const rulers = compare && rows.some((row) => row.where);
  const grid = !compare
    ? "grid-cols-[minmax(0,1fr)_5rem]"
    : rulers
      ? "grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1.1fr)_5.5rem_minmax(11rem,2fr)_10.5rem]"
      : "grid-cols-[minmax(0,1fr)_6.5rem] sm:grid-cols-[minmax(0,1.3fr)_5rem_minmax(7rem,1.4fr)_10.5rem]";
  return (
    <div>
      {title && <h3 className="mt-2 mb-1 text-sm font-semibold">{title}</h3>}
      <div
        aria-hidden="true"
        className={cn("hidden gap-3.5 pb-1 text-[0.8125rem] text-muted-foreground sm:grid", grid)}
      >
        <span>{labels.metric}</span>
        <span className="text-right">{labels.session}</span>
        {compare && (
          <>
            <span className="flex justify-between">
              <span>◀ {labels.worse}</span>
              <span>{labels.better} ▶</span>
            </span>
            <span className="text-right">{labels.delta}</span>
          </>
        )}
      </div>
      <ul>
        {rows.map((row) => {
          const width = row.gap === null ? 0 : (Math.min(Math.abs(row.gap), 50) / 50) * 50;
          const against =
            row.trend !== "same" ? labels.than : row.where ? labels.norm : labels.facing;
          const formula = fill(labels.formula, { name: row.name });
          return (
            <li
              key={row.id}
              className={cn(
                "grid items-center gap-x-3.5 gap-y-1 border-t border-line-soft py-2 text-sm",
                grid,
              )}
            >
              <span>
                <span className="inline-flex items-center gap-1.5">
                  {row.name}
                  <Link
                    href={`/formulas/${row.id}`}
                    aria-label={formula}
                    title={formula}
                    className="inline-grid size-5 place-items-center border border-border font-mono text-[0.8125rem] text-muted-foreground italic hover:border-foreground hover:text-foreground"
                  >
                    ƒ
                  </Link>
                </span>
                <FigureNote
                  notes={[
                    withFamily && row.family,
                    row.perRound && labels.perRound,
                    compare && row.lower === true && labels.lowerBetter,
                    row.kind === "ranked" && (row.cases ?? false),
                  ]}
                  className="block text-[0.8125rem] text-muted-foreground"
                />
              </span>
              <span
                className={cn(
                  "text-right font-semibold",
                  compare && !row.where && "hidden sm:block",
                )}
              >
                {row.value}
                {compare && (
                  <span className="block text-[0.8125rem] font-normal text-muted-foreground">
                    {fill(labels.reference, { value: row.reference })}
                  </span>
                )}
              </span>
              {compare && row.where && (
                <>
                  <span className="col-span-2 sm:col-span-1">
                    <PositionRuler
                      position={row.where}
                      tone={row.trend}
                      label={fill(labels.ruler, {
                        name: row.name,
                        value: row.value,
                        reference: row.reference,
                        zone: `${row.trendWord} ${against}`,
                        gap: row.gapText,
                      })}
                    />
                  </span>
                  <span className="col-span-2 flex flex-wrap items-baseline gap-x-2 text-[0.8125rem] sm:col-span-1 sm:block sm:text-right">
                    <Judged trend={row.trend} className="font-semibold">
                      {row.trendWord}
                    </Judged>
                    <span className="text-[0.8125rem] text-muted-foreground tabular-nums sm:block">
                      {against}, <span className="whitespace-nowrap">{row.gapText}</span>
                    </span>
                  </span>
                </>
              )}
              {compare && !row.where && (
                <>
                  <span
                    aria-hidden="true"
                    className="relative col-span-2 h-3.5 before:absolute before:inset-y-[-3px] before:left-1/2 before:w-px before:bg-border sm:col-span-1"
                  >
                    {row.gap !== null && (
                      <span
                        className={cn(
                          "absolute top-[3px] h-2",
                          row.gap >= 0 ? "left-1/2 bg-win" : "right-1/2 bg-loss",
                        )}
                        style={{ width: `${width}%` }}
                      />
                    )}
                  </span>
                  <span className="col-start-2 row-start-1 text-right text-[0.8125rem] text-muted-foreground max-sm:whitespace-nowrap sm:col-start-auto sm:row-start-auto">
                    {row.kind === "neutral" ? (
                      labels.neutral
                    ) : row.kind === "few" ? (
                      row.cases
                    ) : row.kind === "rare" ? (
                      labels.rare
                    ) : row.kind === "none" ? (
                      labels.noReference
                    ) : (
                      <>
                        <span className="text-foreground">{row.gapText}</span>
                        <span className="block text-[0.8125rem]">
                          {" "}
                          <Judged trend={row.trend}>{row.trendWord}</Judged>{" "}
                          {/* On a phone the column is a figure wide: the list's title and the
                              value's reference say it. */}
                          <span className="max-sm:sr-only sm:block">{against}</span>
                        </span>
                      </>
                    )}
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
