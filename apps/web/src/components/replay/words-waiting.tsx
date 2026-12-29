// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useSearchParams } from "next/navigation";
import { SkeletonLine } from "@/components/skeleton";
import { cn } from "@/lib/cn";
import { NAV } from "./round-layout";
import { LinesWaiting, SENTENCE, WORDS_ROOM } from "./waiting";

/** The words of a round's page while it loads: a proof's (`?t=`, in the address already) take more
 * room than another round's. */
export function WordsWaiting() {
  const query = useSearchParams();
  const proof = query.has("t");
  return (
    <>
      {proof && (
        <div className="mt-0.5 leading-snug max-md:text-sm">
          <LinesWaiting widths={["w-4/5"]} />
        </div>
      )}
      <div
        className={cn(
          WORDS_ROOM[!proof ? "round" : query.has("p") ? "proof" : "moment"],
          "text-[1.0625rem] leading-snug md:@6xl:text-[1.375rem] md:@6xl:leading-[1.32]",
        )}
      >
        <LinesWaiting widths={proof ? SENTENCE : SENTENCE.slice(0, 1)} />
      </div>
    </>
  );
}

/** Where the page leads while it loads, over the model or under it: a proof's (`?p=`) is over it. */
export function NavWaiting({ over }: { over: boolean }) {
  const query = useSearchParams();
  if (over !== (query.has("t") && query.has("p"))) return null;
  return (
    <div className={NAV}>
      <SkeletonLine className="text-sm" width="w-48" />
    </div>
  );
}
