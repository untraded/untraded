// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// The part of a proof that waits for its replay: loaded apart, so that the page's own script does
// not carry it (`relief-proof-live.tsx`).
import { useEffect } from "react";
import { ReliefStage } from "@/components/relief/relief-stage";
import { useRelief, useRoundReplay } from "@/components/relief/use-relief";
import type { Theme } from "@/i18n/locale";
import { lineMate, lineMetres } from "@/lib/proof-view";

export interface SceneProps {
  map: string;
  matchId: string;
  round: number;
  /** Where the round opens, and the event it is a proof for, in ticks. */
  start: number;
  event: number;
  me: string;
  /** The finding is about a distance: the line to the closest teammate is shown. Otherwise the
   * player's death is shown with their killer. */
  distance: boolean;
  theme: Theme;
  words: { label: string; you: string; otherStorey: string };
  /** The metres written on the picture, null without a line; the teammate's name when they may not
   * have been the closest. */
  onLine: (metres: number | null, mate: string | null) => void;
}

/** The round, still on its moment. Nothing without a replay, or for one that does not say where it
 * falls on the map: the picture under it stays. */
export function ProofScene({
  map,
  matchId,
  round,
  start,
  event,
  me,
  distance,
  theme,
  words,
  onLine,
}: SceneProps) {
  const { replay } = useRoundReplay(matchId, round, map);
  const controller = useRelief(replay, { me, start, event, distance });
  const shown = controller?.round.mapped ? controller : null;
  const metres = shown && lineMetres(shown.round);
  const mate = shown && lineMate(shown.round);
  useEffect(() => onLine(metres, mate), [metres, mate, onLine]);
  if (!shown) return null;
  return (
    <ReliefStage
      map={map}
      controller={shown}
      theme={theme}
      className="absolute inset-0 aspect-auto sm:aspect-auto"
      words={{
        ...words,
        metres: "{metres}\u00a0m",
        // The picture under it already looks finished: nothing to say while it comes, nor when the
        // round is drawn flat.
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
  );
}
