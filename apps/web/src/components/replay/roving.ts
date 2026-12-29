// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// One stop of the Tab key for a group of buttons, as a toolbar has: the arrows go from one to the
// next, and the group is entered again where it was left. Without a script, each stays a stop.
import { type RefObject, useLayoutEffect, useRef } from "react";
import { rovedTo } from "@/lib/round-keys";

const STOPS = "button:not(:disabled)";

/** `row`: the arrows left and right; `column`: up and down. */
export function useRoving(host: RefObject<HTMLElement | null>, way: "row" | "column") {
  const last = useRef<HTMLElement | null>(null);
  /** Reached with the pointer: left and right then stay the playback's, as before the press. */
  const pointed = useRef(false);
  // At each render: the buttons and what is disabled may have changed.
  useLayoutEffect(() => {
    const box = host.current;
    if (!box) return;
    const stops = () => [...box.querySelectorAll<HTMLElement>(STOPS)];
    const settle = () => {
      const all = stops();
      const one = last.current && all.includes(last.current) ? last.current : all[0];
      for (const stop of all) stop.tabIndex = stop === one ? 0 : -1;
    };
    const onFocus = ({ target }: FocusEvent) => {
      last.current = (target as Element).closest<HTMLElement>(STOPS);
      settle();
    };
    const onPointer = () => {
      pointed.current = true;
    };
    const onBlur = ({ relatedTarget }: FocusEvent) => {
      // From a button of the group to another: still the pointer's.
      if (!box.contains(relatedTarget as Node | null)) pointed.current = false;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (way === "row" && pointed.current) return;
      // On a phone some have no room: they cannot have the focus.
      const seen = stops().filter((stop) => stop.getClientRects().length > 0);
      const at = seen.findIndex((stop) => stop.contains(event.target as Node));
      const to = at < 0 ? null : rovedTo(event.key, at, seen.length, way);
      if (to === null) return;
      event.preventDefault();
      seen[to]?.focus();
    };
    settle();
    box.addEventListener("focusin", onFocus);
    box.addEventListener("focusout", onBlur);
    box.addEventListener("pointerdown", onPointer);
    box.addEventListener("keydown", onKey);
    return () => {
      box.removeEventListener("focusin", onFocus);
      box.removeEventListener("focusout", onBlur);
      box.removeEventListener("pointerdown", onPointer);
      box.removeEventListener("keydown", onKey);
    };
  });
}
