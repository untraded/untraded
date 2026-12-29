// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { cn } from "@/lib/cn";

const CHIP =
  "inline-flex h-7 items-center gap-1.5 border border-border px-2.5 text-[0.8125rem] text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=true]:border-highlight aria-[current=true]:bg-highlight-soft aria-[current=true]:font-semibold aria-[current=true]:text-foreground pointer-coarse:h-11";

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
export function FilterLinks({
  label,
  choices,
  line = false,
}: {
  label: string;
  choices: FilterChoice[];
  /** Keeps to one line on a phone, the choices scrolling sideways, where several filters would
   * push the page down. */
  line?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-1.5",
        line && "max-md:w-full max-md:flex-nowrap",
      )}
    >
      <span
        className={cn("mr-1 text-[0.8125rem] text-muted-foreground", line && "shrink-0 max-md:w-9")}
        aria-hidden="true"
      >
        {label}
      </span>
      <ul
        aria-label={label}
        className={cn(
          "flex flex-wrap gap-1",
          // The padding leaves room for the focus ring, which the scrolling would cut; the end
          // fades, so that the line reads as going on.
          line &&
            "max-md:-my-1 max-md:min-w-0 max-md:flex-nowrap max-md:overflow-x-auto max-md:p-1 max-md:pr-8 max-md:[mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)]",
        )}
      >
        {choices.map((c) => (
          // Where the browser knows it, the line starts scrolled to the current choice.
          <li
            key={c.key}
            className={cn(
              line && "shrink-0",
              line && c.current && "max-md:[scroll-initial-target:nearest]",
            )}
          >
            <Link
              href={c.href}
              aria-current={c.current ? "true" : undefined}
              className={cn(CHIP, line && "max-md:h-9 max-md:px-3")}
            >
              {c.label}
              {c.count && (
                <>
                  <span aria-hidden="true" className="text-[0.8125rem] font-normal tabular-nums">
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
