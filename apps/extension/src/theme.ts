// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The popup's theme, before anything is drawn: the one it had last time, read at once, then the
// one the extension knows, which takes a moment.

import { asTheme } from "./state";

const root = document.documentElement;

function apply(value: unknown): void {
  const theme = asTheme(value);
  if (theme) root.dataset.theme = theme;
  else delete root.dataset.theme;
}

try {
  apply(localStorage.getItem("theme"));
} catch {
  // No such storage in this browser: the theme only comes a moment later.
}

function keep(value: unknown): void {
  apply(value);
  try {
    localStorage.setItem("theme", asTheme(value) ?? "");
  } catch {}
}

chrome.storage.local.get({ theme: null }).then(({ theme }) => keep(theme), console.error);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.theme) keep(changes.theme.newValue);
});
