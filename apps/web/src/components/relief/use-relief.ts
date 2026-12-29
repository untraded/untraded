// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// A page's way to a round on the model: the replay, the controller over it, and its state.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createController, type ReliefController, type ReliefState } from "@/lib/relief/controller";
import { type Opening, reliefRound } from "@/lib/relief/round";
import type { ReliefView } from "@/lib/relief/shots";
import { type Replay, readReplay, replaySrc } from "@/lib/replay";

/** Why there is no round to play: the match has no replay for it (or an empty one), or it could
 * not be read. */
export type ReliefProblem = "missing" | "failed";

/** A round's replay from the API, on the map of its match; `problem` when there is none, `retry` to
 * ask again. */
export function useRoundReplay(matchId: string, round: number, map: string | null) {
  const [answer, setAnswer] = useState<Replay | ReliefProblem | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is what asks again
  useEffect(() => {
    let live = true;
    setAnswer(null);
    // As the server's page preloaded it (`FETCHED`): any option here would ask again.
    fetch(replaySrc(matchId, round))
      .then((response) => readReplay(response, map))
      .catch(() => "failed" as const)
      .then((found) => {
        if (live) setAnswer(found);
      });
    return () => {
      live = false;
    };
  }, [matchId, round, map, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const problem = typeof answer === "string" ? answer : null;
  return { replay: typeof answer === "string" ? null : answer, problem, retry };
}

/** The controller of a replay, opened still on its moment; null without a replay, or for one with
 * nothing in it. `view`: the view it opens on, read once. */
export function useRelief(
  replay: Replay | null,
  { me, start = null, event = null, at = null, distance = true }: Opening,
  view?: ReliefView,
): ReliefController | null {
  const first = useRef(view);
  first.current = view;
  const controller = useMemo(() => {
    const round = replay && reliefRound(replay, { me, start, event, at, distance });
    return round ? createController(round, { view: first.current }) : null;
  }, [replay, me, start, event, at, distance]);
  useEffect(() => () => controller?.destroy(), [controller]);
  return controller;
}

const nothing = () => () => {};

/** The controller's state. It has no time in it: what reads it is rendered on a press or when
 * something happens, never at each frame. */
export function useReliefState(controller: ReliefController | null): ReliefState | null {
  const read = () => controller?.getState() ?? null;
  return useSyncExternalStore(controller?.subscribe ?? nothing, read, read);
}

/** What a page writes at each frame (a clock, a head on a curve): `write` gets the time, now and
 * each time it moves, and puts it in the page through refs. Nothing is rendered. It must write only
 * what changed. */
export function useReliefTick(
  controller: ReliefController | null,
  write: (tick: number, controller: ReliefController) => void,
) {
  const latest = useRef(write);
  useLayoutEffect(() => {
    latest.current = write;
  });
  useLayoutEffect(() => {
    if (!controller) return;
    const run = (tick: number) => latest.current(tick, controller);
    run(controller.tick());
    return controller.onTick(run);
  }, [controller]);
}

/** A value of the time that changes by steps (who is alive, a whole second): the component is
 * rendered when it changes. A plain value only, and never the tick itself: see `useReliefTick`. */
export function useReliefStep<T extends string | number | boolean | null>(
  controller: ReliefController | null,
  read: (tick: number, controller: ReliefController) => T,
): T | null {
  const subscribe = useCallback(
    (changed: () => void) => {
      if (!controller) return () => {};
      const undo = [controller.onTick(changed), controller.subscribe(changed)];
      return () => {
        for (const stop of undo) stop();
      };
    },
    [controller],
  );
  const now = () => (controller ? read(controller.tick(), controller) : null);
  return useSyncExternalStore(subscribe, now, now);
}
