// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";

const CHIP =
  "inline-flex h-7 items-center gap-1.5 rounded-sm border border-border px-2.5 text-[0.8125rem] text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=true]:border-highlight aria-[current=true]:bg-highlight-soft aria-[current=true]:font-semibold aria-[current=true]:text-foreground";

export interface FilterChoice {
  key: string;
  label: string;
  href: string;
  current: boolean;
  /** A count beside the label, with what it counts for assistive technologies. */
  count?: { value: number; label: string };
}

/** One filter: a label and its choices as links, the current one marked by `aria-current` and a
 * filled, bordered chip (not the colour alone). Links, so that the page works without script and
 * its address can be shared. */
export function FilterLinks({ label, choices }: { label: string; choices: FilterChoice[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs text-muted-foreground">{label}</span>
      <ul className="flex flex-wrap gap-1">
        {choices.map((c) => (
          <li key={c.key}>
            <Link href={c.href} aria-current={c.current ? "true" : undefined} className={CHIP}>
              {c.label}
              {c.count && (
                <>
                  <span aria-hidden="true" className="text-xs font-normal tabular-nums opacity-80">
                    {c.count.value}
                  </span>
                  <span className="sr-only">, {c.count.label}</span>
                </>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
