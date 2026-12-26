// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { extensionMessage, type StartProblem, startMessage, startProblem } from "@/lib/extension";

/** The extension asks this server for the matches first, and gives up after 10 s. */
const START_MS = 15_000;

export type StartState = "idle" | "starting" | "started" | StartProblem;

/**
 * Asks the extension of this browser to start the import, as its own main button does, or to show
 * the tab of the one going on. The player still clicks "Watch demo" on FACEIT themselves. It only
 * listens to a page of the instance it is linked to: elsewhere it keeps quiet, which reads as
 * `failed` after a while. `mark`: the link of the account signed in, without which it starts
 * nothing. `outOfDate`: whether that link is no longer the account's, asked before the page says that
 * the extension is not linked to it. `forget` clears what was said, once it is old news.
 */
export function useStartImport(
  mark: string | null,
  outOfDate: () => Promise<boolean>,
): {
  state: StartState;
  begin: () => void;
  forget: () => void;
} {
  const [state, setState] = useState<StartState>("idle");
  const waiting = useRef<number | null>(null);
  /** The last press or answer: what an earlier answer led to is dropped. */
  const last = useRef(0);

  const settle = useCallback((outcome: StartState) => {
    if (waiting.current !== null) window.clearTimeout(waiting.current);
    waiting.current = null;
    setState(outcome);
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const said = extensionMessage(event, { origin: window.location.origin, window });
      // Even late: it says how things are now.
      if (said?.type !== "untraded:started") return;
      last.current += 1;
      const now = last.current;
      if (said.ok || said.reason !== "other_link") {
        settle(said.ok ? "started" : startProblem(said.reason));
        return;
      }
      void outOfDate().then((old) => {
        if (now === last.current) settle(old ? { kind: "stale" } : startProblem(said.reason));
      });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [settle, outOfDate]);

  useEffect(
    () => () => {
      if (waiting.current !== null) window.clearTimeout(waiting.current);
      waiting.current = null;
      last.current += 1;
    },
    [],
  );

  // Linked meanwhile: that it was not is no longer true.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mark` is what changed, not read
  useEffect(() => {
    setState((s) => (typeof s === "object" && s.kind === "unlinked" ? "idle" : s));
  }, [mark]);

  const begin = useCallback(() => {
    const message = startMessage(mark);
    if (waiting.current !== null || !message) return;
    last.current += 1;
    waiting.current = window.setTimeout(() => settle(startProblem(null)), START_MS);
    setState("starting");
    window.postMessage(message, window.location.origin);
  }, [settle, mark]);

  const forget = useCallback(() => {
    // Not while the extension is about to answer. Nor a page out of date, until the next press: it
    // is another account's list that came, and the player is still to check which one.
    if (waiting.current !== null) return;
    setState((s) => (typeof s === "object" && s.kind === "stale" ? s : "idle"));
  }, []);

  return { state, begin, forget };
}
