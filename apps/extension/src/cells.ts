// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** Draws an import's progress: one cell per match. The words beside it say it too. */
export function drawCells(cells: HTMLElement, done: number, total: number): void {
  cells.setAttribute("aria-hidden", "true");
  cells.hidden = total < 2;
  cells.replaceChildren(
    ...Array.from({ length: total }, (_, i) => {
      const cell = document.createElement("i");
      if (i < done) cell.className = "done";
      else if (i === done) cell.className = "now";
      return cell;
    }),
  );
}
