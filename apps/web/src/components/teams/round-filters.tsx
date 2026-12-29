// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { SlidersHorizontal } from "lucide-react";
import { useId, useOptimistic, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useAddress } from "./use-address";

export interface FilterOption {
  value: string;
  label: string;
}

export interface FilterField {
  /** Its name in the address. */
  name: string;
  label: string;
  /** The current choice, as in the address; empty for no filter. */
  value: string;
  /** The value the address leaves out. */
  fallback: string;
  options: FilterOption[];
  /** Options under a heading each, after the plain ones. */
  groups?: { label: string; options: FilterOption[] }[];
}

/**
 * The filters of a list as one compact form of selects: a choice changes the address at once, and
 * the page with it. Without script the form is sent with its button, to the same address. On a
 * phone the fields fold behind a button that says how many are set; with `beside`, wherever they
 * have no column of their own (72rem, the radar view). `keep` is what else the address carries,
 * which no field sets: the form sent without script needs it.
 */
export function RoundFilters({
  action,
  fields,
  keep = {},
  active,
  beside = false,
  labels,
}: {
  action: string;
  fields: FilterField[];
  keep?: Record<string, string>;
  active: number;
  beside?: boolean;
  labels: { form: string; toggle: string; apply: string };
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { pending, ask } = useAddress();
  // The address's own, and at once those just chosen: they go if their page is given up.
  const [values, choose] = useOptimistic(
    fields.map((f) => f.value),
    (shown, { index, value }: { index: number; value: string }) =>
      shown.map((v, i) => (i === index ? value : v)),
  );

  function change(index: number, value: string) {
    const field = fields[index];
    if (!field) return;
    // This one only: the others may show what a link just asked to take off.
    ask(
      { [field.name]: value && value !== field.fallback ? value : null, offset: null },
      { meanwhile: () => choose({ index, value }) },
    );
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a GET form of filters, named for its landmark
    <form role="search" aria-label={labels.form} action={action} aria-busy={pending}>
      <Button
        type="button"
        variant="outline"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={cn(
          "pointer-coarse:h-11 [@media(scripting:none)]:hidden",
          beside ? "md:@6xl:hidden" : "md:hidden",
        )}
      >
        <SlidersHorizontal aria-hidden="true" />
        {labels.toggle}
        {active > 0 && (
          <span aria-hidden="true" className="text-xs text-muted-foreground tabular-nums">
            {active}
          </span>
        )}
      </Button>
      <div
        id={id}
        className={cn(
          "grid grid-cols-2 gap-x-3 gap-y-2 max-md:mt-3 md:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]",
          beside && "md:mt-3 md:@6xl:mt-0 md:@6xl:grid-cols-2",
          !open && "max-md:hidden [@media(scripting:none)]:grid",
          !open && beside && "md:@max-6xl:hidden",
        )}
      >
        {fields.map((field, index) => (
          <div key={field.name} className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${id}-${field.name}`} className="text-xs text-muted-foreground">
              {field.label}
            </label>
            <select
              id={`${id}-${field.name}`}
              name={field.name}
              value={values[index]}
              onChange={(event) => change(index, event.target.value)}
              className={cn(
                "h-9 w-full border bg-card px-2 text-sm md:h-8",
                values[index] !== field.fallback
                  ? "border-highlight bg-highlight-soft font-semibold"
                  : "border-input",
              )}
            >
              {field.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
              {field.groups?.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
        ))}
      </div>
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <noscript>
        <button
          type="submit"
          className="mt-2 h-8 border border-border bg-card px-3 text-sm font-medium"
        >
          {labels.apply}
        </button>
      </noscript>
    </form>
  );
}
