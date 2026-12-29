<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Baking the scale models

Run by hand when a radar changes; nothing here ships to the browser.

1. `outlines.py` (Python, numpy and opencv) reads our radars (`public/radars/*.svg`) and writes the
   outlines of four terraces and of the solids between them. Nuke, Train and Vertigo give two models
   in the same box: the whole building, and its lower storey alone.
2. `pack.mjs` (Node, needs the path of the `earcut` module) triangulates the tops and writes
   `public/relief/<map>.json`: 4 to 21 kB gzipped a model.
3. `stills.mjs` (Node, puppeteer-core and Chrome) opens the running site and saves what the engine
   draws of each bare map as `public/relief/stills/<map>-<dark|light>.webp`, 720 x 600: the picture
   shown without JavaScript and before the model is there.
4. `apps/web/dev/map_thumbs.py` (Python, Pillow) cuts and shrinks these pictures into
   `public/relief/thumbs/`, the small models of the lists of matches. Run it after `stills.mjs`.

`public/relief/sample-round.json` is the round of the public page, cut by
`apps/web/dev/sample_round.py` from the anonymized fixture of `packages/untraded-py`: the seconds
around one death (`HERO` in `src/lib/landing.ts`), its names invented. It is MIT, as the fixture is.
The page draws its answer over the still of the map: a change of the still's shot moves it, which
`test/landing.test.ts` says.

The models and their pictures derive from our radars: CC BY 4.0, "The Untraded Authors".
