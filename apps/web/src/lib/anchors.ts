// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Links to a part of the page (`#metrics`): it opens when it is folded, and it may come after the
// link was followed, when a browser no longer scrolls to it. Runs in the browser.

/** The part a link asked for before it was there, and where the page stood then. */
let asked: { id: string; y: number } | null = null;

const inBrowser = typeof window !== "undefined";
// The page was opened at that part: it starts at its top, unless the browser put it back elsewhere.
if (inBrowser && location.hash) asked = { id: location.hash.slice(1), y: 0 };

/** The part of this page that a click leads to, if it is on such a link. */
function clicked(event: Event): string | null {
  const at = event.target;
  const href = at instanceof Element ? at.closest("a")?.getAttribute("href") : null;
  return href && /^#./.test(href) ? href.slice(1) : null;
}

/** Notes which part a link asks for while it is on its way. From the first screen, which is there
 * before it. */
export function watchAnchors(): () => void {
  const ask = (id: string | null) => {
    if (id) asked = document.getElementById(id) ? null : { id, y: scrollY };
  };
  const onHash = () => ask(location.hash.slice(1));
  const onClick = (event: Event) => ask(clicked(event));
  addEventListener("hashchange", onHash);
  document.addEventListener("click", onClick);
  return () => {
    removeEventListener("hashchange", onHash);
    document.removeEventListener("click", onClick);
  };
}

/** Scrolls to the part a link asked for before it came: once, and not if the page has been scrolled
 * since. After two frames: opened, it has its height. */
function arrive(id: string): void {
  if (asked?.id !== id) return;
  const { y } = asked;
  asked = null;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (Math.abs(scrollY - y) <= 1) document.getElementById(id)?.scrollIntoView();
    }),
  );
}

/** Opens what is folded under `id` when a link leads to it, from this page or another (a browser
 * only does so for what is inside a `<details>`), and goes to it if it came after the link. To be
 * called when it mounts. */
export function followAnchor(id: string, open: () => void): () => void {
  const onHash = () => {
    if (location.hash === `#${id}`) open();
  };
  // The same link twice does not change the address.
  const onClick = (event: Event) => {
    if (clicked(event) === id) open();
  };
  onHash();
  if (location.hash === `#${id}`) arrive(id);
  addEventListener("hashchange", onHash);
  document.addEventListener("click", onClick);
  return () => {
    removeEventListener("hashchange", onHash);
    document.removeEventListener("click", onClick);
  };
}
