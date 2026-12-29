// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** The page's parts that come after its skeleton are sent hidden, and a script puts them in place.
 * Tailwind's own `[hidden]` rule is important, in the layer `base`: only an earlier one wins. */
const SHOWN = '@layer theme{[id^="S:"]{display:block!important}}';
/** Beside the rail, folded or not, and as wide as the page's area (`cqw`). */
const PLACED =
  '[id^="S:"]{position:absolute;inset:0 0 auto;padding:4rem 1rem 6rem;container-type:inline-size}' +
  '@media (width>=48rem){[id^="S:"]{left:15rem;padding:1rem}}';

/**
 * For who has no JavaScript, in a `loading.tsx`: the page shows as it was sent, and its skeleton
 * goes. `shell`: the page stands in the frame of the signed-in pages, which is empty then.
 */
export function WithoutScript({ shell = false }: { shell?: boolean }) {
  return (
    <noscript>
      <style>{`${SHOWN}[aria-busy="true"]{display:none}${shell ? PLACED : ""}`}</style>
    </noscript>
  );
}
