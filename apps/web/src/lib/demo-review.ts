// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The public demo's team review in the page's language. A comment has one text, whatever the
// reader's language, and the demo's review is written in English (`untraded demo team`); its
// French is in `demo-review-fr.json` (`untraded demo texts`). Only the demo account's pages
// read it: a real team's review is always shown as its members wrote it.

import type { MatchReview, Playlist, PlaylistSummary, TeamRoundList } from "./api";
import french from "./demo-review-fr.json";

/** English text of the demo's review to the text shown. */
export type DemoTexts = Readonly<Record<string, string>>;

const FRENCH: DemoTexts = french;

/** The demo's team (`untraded.demo_team.TEAM_SLUG`). */
export const DEMO_TEAM_SLUG = "demo-esports";

/** The texts to show the demo account on its team's pages in `locale`; `null` for anyone
 * else, any other team, or in English. */
export function demoTexts(locale: string, demo: boolean, slug: string): DemoTexts | null {
  return demo && slug === DEMO_TEAM_SLUG && locale === "fr" ? FRENCH : null;
}

function say(texts: DemoTexts, text: string): string {
  return (Object.hasOwn(texts, text) ? texts[text] : undefined) ?? text;
}

/** One text of the review as the page shows it. */
export function shownText(text: string, texts: DemoTexts | null): string {
  return texts ? say(texts, text) : text;
}

export function translateRounds(list: TeamRoundList, texts: DemoTexts | null): TeamRoundList {
  if (!texts) return list;
  return {
    ...list,
    items: list.items.map((r) => ({ ...r, tags: r.tags.map((tag) => say(texts, tag)) })),
  };
}

export function translateReview(review: MatchReview, texts: DemoTexts | null): MatchReview {
  if (!texts) return review;
  return {
    ...review,
    comments: review.comments.map((c) => ({ ...c, body: say(texts, c.body) })),
    tags: review.tags.map((t) => ({ ...t, tags: t.tags.map((tag) => say(texts, tag)) })),
    playlists: review.playlists.map((p) => ({ ...p, name: say(texts, p.name) })),
  };
}

export function translateSummary<T extends PlaylistSummary>(
  playlist: T,
  texts: DemoTexts | null,
): T {
  if (!texts) return playlist;
  return {
    ...playlist,
    name: say(texts, playlist.name),
    description: say(texts, playlist.description),
  };
}

export function translatePlaylist(playlist: Playlist, texts: DemoTexts | null): Playlist {
  if (!texts) return playlist;
  return {
    ...translateSummary(playlist, texts),
    items: playlist.items.map((i) => ({ ...i, tags: i.tags.map((tag) => say(texts, tag)) })),
  };
}
