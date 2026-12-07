// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useState } from "react";
import { cn } from "@/lib/cn";

/** How many of the team's tags are offered at once. */
const SHOWN = 6;

/** The tags typed so far (comma-separated), and the one being typed (after the last comma). A
 * last tag that is one of the team's already, whole, counts as typed. */
export function splitTags(
  value: string,
  known: readonly string[] = [],
): { done: string[]; typing: string } {
  const parts = value.split(",");
  const typing = (parts.pop() ?? "").trim();
  const done = parts.map((p) => p.trim()).filter(Boolean);
  if (typing && known.some((tag) => tag.toLowerCase() === typing.toLowerCase())) {
    return { done: [...done, typing], typing: "" };
  }
  return { done, typing };
}

/** The team's tags worth offering: not on the round yet (whatever the case), matching what is
 * being typed, most used first (the order the API gives). */
export function tagCandidates(value: string, suggestions: readonly string[]): string[] {
  const { done, typing } = splitTags(value, suggestions);
  const present = new Set(done.map((t) => t.toLowerCase()));
  const wanted = typing.toLowerCase();
  return suggestions
    .filter((tag) => !present.has(tag.toLowerCase()) && tag.toLowerCase() !== wanted)
    .filter((tag) => !wanted || tag.toLowerCase().includes(wanted))
    .slice(0, SHOWN);
}

/** Puts `tag` in place of the one being typed, ready for the next. */
export function withTag(value: string, tag: string, known: readonly string[] = []): string {
  const { done } = splitTags(value, known);
  return `${[...done, tag].join(", ")}, `;
}

/**
 * The tags of a round, comma-separated, with the team's tags already in use offered under it:
 * a click puts one in place of the one being typed. Without JavaScript, a plain field.
 */
export function TagInput({
  id,
  name,
  defaultValue,
  maxLength,
  describedBy,
  className,
  suggestions,
  labels,
}: {
  id: string;
  name: string;
  defaultValue: string;
  maxLength: number;
  describedBy: string;
  className: string;
  /** The team's tags, most used first. */
  suggestions: readonly string[];
  /** `add` holds a literal `{tag}`, replaced by each tag (a server page cannot pass a function). */
  labels: { suggestions: string; add: string };
}) {
  const [value, setValue] = useState(defaultValue);
  const candidates = tagCandidates(value, suggestions);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <input
        id={id}
        name={name}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        maxLength={maxLength}
        aria-describedby={describedBy}
        autoComplete="off"
        className={className}
      />
      {candidates.length > 0 && (
        <ul aria-label={labels.suggestions} className="flex flex-wrap gap-1">
          {candidates.map((tag) => (
            <li key={tag}>
              <button
                type="button"
                aria-label={labels.add.replace("{tag}", tag)}
                title={tag}
                onClick={() => {
                  const next = withTag(value, tag, suggestions);
                  if (next.length <= maxLength) setValue(next);
                  document.getElementById(id)?.focus();
                }}
                className={cn(
                  "max-w-48 truncate rounded-sm border border-border bg-card px-1.5 py-0.5 text-xs",
                  "text-muted-foreground hover:border-foreground/40 hover:text-foreground",
                )}
              >
                {tag}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
