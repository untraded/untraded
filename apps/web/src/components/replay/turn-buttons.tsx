// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// Turns the model without a pointer to drag it with. Pressing a view gives it back as it was. Plain
// arrows here were taken for the previous and the next proof: these go round a table.
import { useRef } from "react";
import { cn } from "@/lib/cn";
import type { ReliefController } from "@/lib/relief/controller";
import type { RoundLabels } from "./round-labels";
import { PRESS } from "./round-layout";
import { useRoving } from "./roving";

/** Degrees at each press. */
const YAW = 15;
const PITCH = 8;

/** The way round: over the near edge of the table to turn it, up or down its side to tilt it. Drawn
 * to the right and upwards; the others are its mirrors. */
const WAYS = {
  turn: "M3.7 8.2C1 12 5 17 12 17c4.7 0 8.2-2.1 8.7-5M16.5 13.4l4.3-2.7 1.9 4.7M7.5 6.3C8.8 5.8 10.3 5.5 12 5.5c2.2 0 4.2.5 5.7 1.3",
  tilt: "M3.5 19h8M3.5 19l7-9.5M15.5 18.5c3-3 4-7.2 2.8-11.5M14.6 9.2l3.4-3.2 3.6 2.5",
};

function Way({ way, mirrored }: { way: keyof typeof WAYS; mirrored: boolean }) {
  const mirror = way === "turn" ? "-scale-x-100" : "-scale-y-100";
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={cn("size-5", mirrored && mirror)}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={WAYS[way]} />
    </svg>
  );
}

export function TurnButtons({
  controller,
  labels,
}: {
  controller: ReliefController;
  labels: RoundLabels;
}) {
  const host = useRef<HTMLDivElement>(null);
  useRoving(host, "row");
  const { left, right, higher, lower } = labels.turn;
  const buttons = [
    // The near side goes where the arrow says, as under the hand.
    { text: left, by: { yaw: YAW }, way: "turn", mirrored: true },
    { text: right, by: { yaw: -YAW }, way: "turn", mirrored: false },
    // On a phone there is little room, and the finger does not do it either.
    { text: higher, by: { pitch: PITCH }, way: "tilt", mirrored: false },
    { text: lower, by: { pitch: -PITCH }, way: "tilt", mirrored: true },
  ] as const;
  return (
    <div
      ref={host}
      role="toolbar"
      aria-label={labels.turn.title}
      className="absolute right-1 bottom-1 z-[1] flex md:right-3 md:bottom-3"
    >
      {buttons.map(({ text, by, way, mirrored }) => (
        <button
          key={text}
          type="button"
          aria-label={text}
          title={text}
          onClick={() => controller.turn(by)}
          className={cn(PRESS, "bg-background/70", way === "tilt" && "max-md:hidden")}
        >
          <Way way={way} mirrored={mirrored} />
        </button>
      ))}
    </div>
  );
}
