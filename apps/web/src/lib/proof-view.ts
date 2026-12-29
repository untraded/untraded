// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// How a proof is shown still on the model (`components/relief-proof.tsx`): on which maps, and
// whether the line to the closest teammate is its answer. Pure.
import { modelStoreys } from "@/lib/relief/model";
import type { ReliefRound } from "@/lib/relief/round";

/** The rules about a distance: their proofs are the player's deaths too far from a teammate. */
const DISTANCE_RULES: ReadonlySet<string> = new Set([
  "trade.untraded_deaths",
  "trade.isolated_deaths",
  "pos.recurring_death_spot",
]);

export const aboutDistance = (rule: string): boolean => DISTANCE_RULES.has(rule);

/** Whether we have a model of the map, hence a picture to show. */
export const isDrawn = (map: string | null | undefined): map is string =>
  modelStoreys(map).length > 0;

/** The teammate at the end of the line, when they may not have been the closest (`OwnDeath.full`):
 * they are then named, and called nothing more. */
export const lineMate = ({ death }: Pick<ReliefRound, "death">): string | null =>
  death?.mate && !death.full ? death.mate.name : null;

/** The whole metres written on the line, when the picture has one. */
export function lineMetres({ moment, death }: Pick<ReliefRound, "moment" | "death">) {
  const metres = moment.kind === "death" ? death?.mate?.metres : undefined;
  return metres === undefined ? null : Math.floor(metres);
}
