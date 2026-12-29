// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// French punctuation keeps to its word: a line never starts with ":" or "%", nor ends with "«".
// In both languages, a unit keeps to its number ("72 m"). The one place that binds them: the messages
// when they are read (`i18n/request.ts`), and what a page cuts out of them. Pure.

/** A text with its numbers, or the arguments that stand for them, and their units held together. */
export const holdUnits = (text: string): string =>
  text.replace(/(?<=[\d}]) (?=(?:m|ms|s|min|h|pts|%)(?![\p{L}\d'’]))/gu, "\u00a0");

export const bound = (text: string): string =>
  holdUnits(text)
    .replace(/ (?=[:;?!%»])/g, "\u00a0")
    .replace(/« /g, "«\u00a0");

/** Every text of a tree of messages, bound. */
export function boundAll<T>(tree: T): T {
  if (typeof tree === "string") return bound(tree) as T;
  if (Array.isArray(tree)) return tree.map(boundAll) as T;
  if (tree && typeof tree === "object") {
    return Object.fromEntries(Object.entries(tree).map(([key, of]) => [key, boundAll(of)])) as T;
  }
  return tree;
}
