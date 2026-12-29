// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { LandingScene, LandingSceneProps } from "@/components/landing-scene";
import { cn } from "@/lib/cn";
import { lazyModule } from "@/lib/lazy";
import { modelWanted } from "@/lib/relief/wish";

const scene = lazyModule(() => import("@/components/landing-scene"));

/** Under the picture, the caption then the button, which ends where the page does; side by side as
 * soon as there is room. On a laptop they start in the empty foot of the picture, below the model,
 * and go left of it when a low window makes it small. */
const FOOT =
  "relative flex flex-col gap-3 px-4 pt-2 text-sm md:flex-row md:items-end md:justify-between md:gap-6 md:px-8 lg:mt-[-5%] lg:ml-[min(5%,100%-35.5rem-var(--edge)+var(--bleed))] lg:pr-[calc(var(--edge)-var(--bleed))] lg:pl-0";

/**
 * The first screen's picture and its caption. As sent: a still image and the answer drawn over it
 * (`children`), which is all there is without a script, without WebGL2 or with reduced motion. Once
 * the page is loaded and idle, the same picture on the model, framed alike, which the visitor may
 * play.
 */
export function LandingModel({
  children,
  caption,
  ...round
}: Omit<LandingSceneProps, "onModel" | "button"> & { children: ReactNode; caption: ReactNode }) {
  const [Scene, setScene] = useState<typeof LandingScene | null>(null);
  const [drawn, setDrawn] = useState(false);
  /** Where the scene puts its button: its place is kept from the start. */
  const [button, setButton] = useState<HTMLDivElement | null>(null);
  const tried = useRef(false);
  useEffect(() => {
    if (tried.current || !modelWanted()) return;
    let live = true;
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fetch = () => {
      tried.current = true;
      scene.load().then(
        (loaded) => {
          if (live) setScene(() => loaded.LandingScene);
        },
        () => {},
      );
    };
    // After everything the page itself needs.
    const wait = () => {
      idle = window.requestIdleCallback?.(fetch, { timeout: 2000 });
      if (idle === undefined) timer = setTimeout(fetch, 300);
    };
    if (document.readyState === "complete") wait();
    else addEventListener("load", wait, { once: true });
    return () => {
      live = false;
      removeEventListener("load", wait);
      if (idle !== undefined) cancelIdleCallback(idle);
      clearTimeout(timer);
    };
  }, []);
  /** Drawn on anything else than the model, it would be less than the still image: it goes. */
  const onModel = useCallback((kind: "model" | "flat" | null) => {
    setDrawn(kind === "model");
    if (kind === "flat") setScene(null);
  }, []);
  return (
    <>
      <div
        data-proof="alone"
        className="@container relative mx-auto aspect-[6/5] max-w-[44rem] lg:max-w-none"
      >
        <div
          className={cn("absolute inset-0 transition-opacity duration-500", drawn && "opacity-0")}
        >
          {children}
        </div>
        {Scene && (
          <div
            className={cn(
              "absolute inset-0 transition-opacity duration-500",
              !drawn && "invisible opacity-0",
            )}
          >
            <Scene {...round} onModel={onModel} button={drawn ? button : null} />
          </div>
        )}
      </div>
      <figcaption className={FOOT}>
        <p className="min-w-0 lg:max-w-[22rem]">{caption}</p>
        <div
          ref={setButton}
          className="flex min-h-11 shrink-0 items-end md:min-w-56 md:justify-end"
        />
      </figcaption>
    </>
  );
}
