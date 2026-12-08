// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

const MOST = 25; // cells there is room for

/** How wide each cell is, in matches, and what it stands for. */
export function cellsOf(done: number, total: number): { look: string; size: number }[] {
  const cells = [
    { look: "done", size: done },
    { look: "now", size: total > done ? 1 : 0 },
    { look: "", size: Math.max(0, total - done - 1) },
  ].filter(({ size }) => size > 0);
  if (total > MOST) return cells;
  return cells.flatMap(({ look, size }) => Array.from({ length: size }, () => ({ look, size: 1 })));
}

/** Draws an import's progress: one cell per match, or a bar when they are many. The words beside
 * it say it too. */
export function drawCells(element: HTMLElement, done: number, total: number): void {
  element.setAttribute("aria-hidden", "true");
  element.hidden = total < 2;
  element.replaceChildren(
    ...cellsOf(done, total).map(({ look, size }) => {
      const cell = document.createElement("i");
      cell.className = look;
      cell.style.flexGrow = String(size);
      return cell;
    }),
  );
}
