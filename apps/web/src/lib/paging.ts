// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** One page of a list read with one item more than it shows (`limit = size + 1`): the extra item
 * only says whether an older page exists, so a page that is exactly full offers no empty next page. */
export type Page<T> = {
  items: T[];
  /** An older page exists. */
  more: boolean;
  /** The 1-based range shown, `null` when the page is empty. */
  range: { from: number; to: number } | null;
  /** Past the end of the list: an offset beyond its last item. */
  beyond: boolean;
};

/** Cuts what the API returned (up to `size + 1` items, from `offset`) into the page to show. */
export function pageOf<T>(fetched: readonly T[], offset: number, size: number): Page<T> {
  const items = fetched.slice(0, size);
  return {
    items,
    more: fetched.length > size,
    range: items.length > 0 ? { from: offset + 1, to: offset + items.length } : null,
    beyond: offset > 0 && items.length === 0,
  };
}

/** The `offset` of a list's search params: a whole number, 0 when missing or invalid. */
export function offsetParam(raw: string | string[] | undefined): number {
  const asked = Math.trunc(Number(raw ?? 0));
  return Number.isSafeInteger(asked) && asked > 0 ? asked : 0;
}

/** The address of the page of `list` (its address, filters included) that starts at `offset`. */
export function pageHref(list: string, offset: number): string {
  return offset > 0 ? `${list}${list.includes("?") ? "&" : "?"}offset=${offset}` : list;
}
