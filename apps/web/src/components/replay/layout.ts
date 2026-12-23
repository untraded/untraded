// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The viewer's columns, shared with its skeleton. The map is a square (`--map`) as tall as leaves
 * the controls and the curve in view under it; side by side from 1024 px, it also leaves the round
 * told beside it at least 22rem (`cqw`: the shell's content column, less its paddings and the gap).
 */
export const VIEWER_COLUMNS =
  "flex flex-col gap-3.5 [--map:clamp(22rem,calc(100dvh-22.25rem),44rem)] lg:grid lg:[--map:clamp(22rem,min(calc(100dvh-22.25rem),calc(100cqw-26.875rem)),44rem)] lg:grid-cols-[minmax(0,var(--map))_minmax(0,1fr)] lg:items-start";
