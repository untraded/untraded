// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// The first screen's round on the model: loaded apart, after the page (`landing-model.tsx`). Still
// on the answer, over the whole map as the picture before it. On the visitor's request, the camera
// goes with the player to their death, then back to where it was.
import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ReliefStage } from "@/components/relief/relief-stage";
import { useRelief, useReliefState } from "@/components/relief/use-relief";
import { Button } from "@/components/ui/button";
import type { Theme } from "@/i18n/locale";
import { HERO } from "@/lib/landing";
import type { Framing } from "@/lib/relief/shots";
import { type Replay, readReplay } from "@/lib/replay";

/** The still picture's own framing. */
const FRAMING: Framing = { shift: [0, 0], scale: 1, line: 1.5 };
/** The player and their teammate: the answer's names. */
const NAMED = 2;
/** Seconds after the death when the line is drawn: the camera then goes back. */
const DRAWN = 0.62;
const FRAME = "absolute inset-0 aspect-auto sm:aspect-auto";

export interface LandingSceneProps {
  theme: Theme;
  words: { label: string; you: string; play: string; pause: string };
  /** What the round is drawn on; null while it is not. */
  onModel: (kind: "model" | "flat" | null) => void;
  /** Where the button goes, beside the caption; null while there is nothing to play. */
  button: HTMLElement | null;
}

export function LandingScene({ theme, words, onModel, button }: LandingSceneProps) {
  const [replay, setReplay] = useState<Replay | null>(null);
  useEffect(() => {
    let live = true;
    fetch(HERO.src)
      .then((response) => readReplay(response))
      .then(
        (found) => {
          if (live && typeof found !== "string") setReplay(found);
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, []);
  const { me, start, event } = HERO;
  const controller = useRelief(replay, { me, start, event }, "map");
  const playing = useReliefState(controller)?.playing ?? false;
  const back = useRef(true);
  useEffect(
    () =>
      controller?.onTick((tick) => {
        if (back.current || tick < event + DRAWN * controller.round.tickrate) return;
        back.current = true;
        controller.look("map");
      }),
    [controller],
  );
  function play() {
    if (!controller) return;
    if (playing) return controller.pause();
    // Paused on the way, it goes on from there.
    const { from, tick } = controller.round.moment;
    const now = controller.tick();
    if (now >= tick || now < from) {
      controller.seek(from);
      controller.look("follow");
    }
    back.current = false;
    controller.playMoment();
  }
  if (!controller) return null;
  return (
    <>
      {/* The page says the same in words, under the picture. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <ReliefStage
          map={HERO.map}
          controller={controller}
          theme={theme}
          framing={FRAMING}
          named={NAMED}
          notes={false}
          onKind={onModel}
          className={FRAME}
          words={{
            label: words.label,
            you: words.you,
            metres: "{metres}\u00a0m",
            otherStorey: "",
            loading: "",
            missing: "",
            failed: "",
            retry: "",
            flat: "",
            unloaded: "",
            unknownMap: "",
            truncated: "",
          }}
        />
      </div>
      {button &&
        createPortal(
          <Button variant="outline" onClick={play}>
            {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            {playing ? words.pause : words.play}
          </Button>,
          button,
        )}
    </>
  );
}
