// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// The two sides at the playback's instant: who is alive, with how much health and what in hand.
// Rendered once; what changes is written in place, and only when it does.
import { memo, useRef } from "react";
import { useReliefTick } from "@/components/relief/use-relief";
import { Panel } from "@/components/ui/panel";
import { cn } from "@/lib/cn";
import type { ReliefController } from "@/lib/relief/controller";
import { isFull, type ReliefPlayer } from "@/lib/relief/round";
import { type Side, weaponName } from "@/lib/replay";
import { fill } from "@/lib/round-answer";
import type { NameOf } from "./event-list";
import type { RoundLabels } from "./round-labels";
import { Shape } from "./shapes";

/** What the page last wrote of a player, and where. */
interface Written {
  row: HTMLElement;
  said: string;
}

export const TeamPanels = memo(function TeamPanels({
  controller,
  sides,
  labels,
  nameOf,
}: {
  controller: ReliefController;
  /** The two sides, the reader's first, and how each is called. */
  sides: { side: Side; name: string }[];
  labels: RoundLabels;
  nameOf: NameOf;
}) {
  const host = useRef<HTMLDivElement>(null);
  const written = useRef(new Map<string, Written>());
  useReliefTick(controller, (tick, { round }) => {
    const up: Record<Side, number> = { CT: 0, T: 0 };
    for (const { player, state, hp, weapon } of controller.players()) {
      const alive = state === "alive";
      if (alive) up[player.side]++;
      const held = alive ? (weaponName(weapon, labels.weapons) ?? "–") : "–";
      const said = `${alive ? hp : -1} ${held}`;
      const row = host.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(player.id)}"]`);
      const was = written.current.get(player.id);
      if (!row || (was?.row === row && was.said === said)) continue;
      written.current.set(player.id, { row, said });
      row.toggleAttribute("data-dead", !alive);
      const [gun, bar, life] = ["weapon", "bar", "life"].map((part) =>
        row.querySelector<HTMLElement>(`[data-${part}]`),
      );
      if (gun) gun.textContent = held;
      if (bar) bar.style.scale = `${alive ? hp / 100 : 0} 1`;
      if (life) life.textContent = alive ? String(hp) : labels.dead;
    }
    for (const side of ["CT", "T"] as const) {
      const count = host.current?.querySelector(`[data-alive="${side}"]`);
      // With a bot that the replay may leave out, the rows alone say who is alive.
      const text = isFull(round, side, tick) ? fill(labels.alive, { count: String(up[side]) }) : "";
      if (count && count.textContent !== text) count.textContent = text;
    }
  });
  const { players } = controller.round;
  return (
    <div ref={host} className="grid gap-x-8 gap-y-6 @3xl:grid-cols-2">
      {sides.map(({ side, name }) => (
        <Panel
          key={side}
          level={3}
          title={
            <span className="inline-flex items-center gap-2">
              <Shape of={side} />
              {name}
            </span>
          }
          aside={<span data-alive={side} className="tabular-nums" />}
          flush
        >
          <ul>
            {players
              .filter((player) => player.side === side)
              .map((player) => (
                <PlayerRow key={player.id} player={player} labels={labels} nameOf={nameOf} />
              ))}
          </ul>
        </Panel>
      ))}
    </div>
  );
});

function PlayerRow({
  player,
  labels,
  nameOf,
}: {
  player: ReliefPlayer;
  labels: RoundLabels;
  nameOf: NameOf;
}) {
  return (
    <li
      data-row={player.id}
      className={cn(
        "group/row grid min-h-9 grid-cols-[minmax(0,1fr)_minmax(0,6.5rem)_5.5rem] items-center gap-x-3 border-b border-line-soft px-1.5 text-sm data-dead:text-muted-foreground",
        player.mine && "bg-muted shadow-[inset_3px_0_0_var(--primary)]",
      )}
    >
      <span className="truncate font-medium group-data-dead/row:line-through">
        {nameOf(player)}
      </span>
      <span data-weapon="" className="truncate text-[0.8125rem] text-muted-foreground" />
      <span className="flex items-center justify-end gap-2">
        <span
          aria-hidden="true"
          className="h-1 min-w-0 flex-1 overflow-hidden bg-highlight-soft group-data-dead/row:invisible"
        >
          <i data-bar="" className="block h-full origin-left bg-foreground" />
        </span>
        <span className="sr-only">{labels.health}</span>
        <span data-life="" className="min-w-7 text-right font-semibold tabular-nums" />
      </span>
    </li>
  );
}
