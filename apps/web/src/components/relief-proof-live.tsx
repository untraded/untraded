// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { ProofScene, SceneProps } from "@/components/relief-proof-scene";
import { cn } from "@/lib/cn";
import { HIT } from "@/lib/hit";
import { lazyModule } from "@/lib/lazy";
import { afterPicture } from "@/lib/relief/after-picture";
import { modelWanted } from "@/lib/relief/wish";

const scene = lazyModule(() => import("@/components/relief-proof-scene"));

/** The caption of a line: a name goes in as it is written, whatever it holds. */
export const captionOf = (
  words: { distance: string; distanceTo: string },
  { metres, mate }: { metres: number; mate: string | null },
): string =>
  (mate === null ? words.distance : words.distanceTo)
    .replace("{metres}", String(metres))
    .replace("{mate}", () => mate ?? "");

/**
 * The frame of a proof: the picture it was sent with (`still`), under the round on the model, whose
 * code and replay are fetched once the frame is in sight and its picture is there. If either never
 * comes, or the visitor would rather do without (`modelWanted`), the picture stays and the caption is
 * still true.
 */
export function ReliefProofLive({
  still,
  frame,
  beside,
  href,
  words,
  ...round
}: Omit<SceneProps, "words" | "onLine"> & {
  still: ReactNode;
  /** The classes of the picture's frame. */
  frame: string;
  /** In a narrow column beside words: the caption then has two lines from the start, as on a phone,
   * so that the distance it brings moves nothing. */
  beside: boolean;
  href: string;
  words: {
    caption: string;
    /** With the distance: to the closest teammate, or to the one it names. */
    distance: string;
    distanceTo: string;
    open: string;
    you: string;
    otherStorey: string;
  };
}) {
  const box = useRef<HTMLDivElement>(null);
  const [Scene, setScene] = useState<typeof ProofScene | null>(null);
  const [line, setLine] = useState<{ metres: number; mate: string | null } | null>(null);
  useEffect(() => {
    const element = box.current;
    if (!element || !modelWanted()) return;
    let live = true;
    let giveUp = () => {};
    const load = () => {
      scene.load().then(
        (loaded) => {
          if (live) setScene(() => loaded.ProofScene);
        },
        () => {},
      );
    };
    const sight = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        sight.disconnect();
        giveUp = afterPicture(element, load);
      },
      { rootMargin: "200px" },
    );
    sight.observe(element);
    return () => {
      live = false;
      sight.disconnect();
      giveUp();
    };
  }, []);
  const onLine = useCallback(
    (metres: number | null, mate: string | null) =>
      setLine(metres === null ? null : { metres, mate }),
    [],
  );
  const caption = line ? captionOf(words, line) : words.caption;

  return (
    <figure className="relative flex flex-col">
      <div ref={box} data-proof className={frame}>
        <div data-still className="absolute inset-0">
          {still}
        </div>
        {Scene && (
          <Scene
            {...round}
            words={{ label: caption, you: words.you, otherStorey: words.otherStorey }}
            onLine={onLine}
          />
        )}
      </div>
      {/* On a phone, room for the second line that the distance brings. Beside the words, it ends
          where the page's content does (`main`, 72rem wide with its inset), not the picture. */}
      <figcaption
        className={cn(
          "gap-x-5 px-4 pt-2 text-sm max-sm:min-h-12 sm:flex sm:flex-wrap sm:items-baseline md:px-8 lg:justify-end lg:pr-[max(2rem,calc(50cqw-34rem))] lg:pl-0",
          beside && "lg:block lg:min-h-12",
        )}
      >
        <span className={cn("mr-3 text-muted-foreground sm:mr-0", beside && "lg:mr-3")}>
          {caption}
        </span>
        {/* The link covers the picture. */}
        <Link
          href={href}
          className={cn(
            "font-semibold text-link underline decoration-1 underline-offset-3 after:absolute after:inset-0 hover:decoration-2",
            HIT,
            beside && "lg:inline-block",
          )}
        >
          {words.open}
        </Link>
      </figcaption>
    </figure>
  );
}
