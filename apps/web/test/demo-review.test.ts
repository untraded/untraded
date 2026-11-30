// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { MatchReview, Playlist, ReviewComment } from "@/lib/api";
import { demoTexts, translatePlaylist, translateReview, translateSummary } from "@/lib/demo-review";

const COACH =
  "Retake on A came in one by one. Wait for the second player and trade the first contact.";

const coach: ReviewComment = {
  id: "c1",
  match_id: "m",
  round: 7,
  tick: 100,
  body: COACH,
  author_name: "Marek",
  mine: false,
  can_edit: false,
  can_delete: false,
  created_at: "2026-11-29T22:00:00Z",
  edited_at: null,
};

const review: MatchReview = {
  comments: [
    coach,
    {
      id: "c2",
      match_id: "m",
      round: 7,
      tick: 100,
      body: "Not in the dictionary",
      author_name: "Kilo",
      mine: false,
      can_edit: false,
      can_delete: false,
      created_at: "2026-11-29T22:15:00Z",
      edited_at: null,
    },
  ],
  tags: [{ round: 7, tags: ["retake", "to drill"] }],
  playlists: [{ id: "p", name: "Retakes to drill", rounds: [7] }],
  permissions: { comment: false, manage: false },
};

describe("demoTexts", () => {
  it("translates for the demo account in French only", () => {
    expect(demoTexts("fr", true, "demo-esports")).not.toBeNull();
    expect(demoTexts("en", true, "demo-esports")).toBeNull();
    expect(demoTexts("fr", false, "demo-esports")).toBeNull();
    expect(demoTexts("fr", true, "another-team")).toBeNull();
  });
});

describe("translateReview", () => {
  it("shows the demo's French, and any other text as written", () => {
    const shown = translateReview(review, demoTexts("fr", true, "demo-esports"));
    expect(shown.comments.map((c) => c.body)).toEqual([
      "Retake sur A : on est arrivés un par un. Attendez le deuxième joueur et tradez le premier contact.",
      "Not in the dictionary",
    ]);
    expect(shown.tags[0]?.tags).toEqual(["retake", "à travailler"]);
    expect(shown.playlists[0]?.name).toBe("Retakes à travailler");
    expect(review.comments[0]?.body).toBe(COACH); // the API's answer is left as it was
  });
  it("changes nothing for anyone else", () => {
    expect(translateReview(review, demoTexts("fr", false, "demo-esports"))).toBe(review);
  });
  it("never reads a text from the object's prototype", () => {
    const odd = { ...review, comments: [{ ...coach, body: "constructor" }] };
    const shown = translateReview(odd, demoTexts("fr", true, "demo-esports"));
    expect(shown.comments[0]?.body).toBe("constructor");
  });
});

describe("translatePlaylist", () => {
  it("translates the name, the description and the tags of its rounds", () => {
    const playlist: Playlist = {
      id: "p",
      name: "Post-plants that worked",
      description: "T rounds we closed after the plant. Watch the positions after the plant.",
      rounds: 1,
      created_at: "2026-11-29T22:00:00Z",
      updated_at: "2026-11-29T22:00:00Z",
      items: [
        {
          match_id: "m",
          round: 14,
          map: "de_ancient",
          played_at: "2026-11-29T19:00:00Z",
          mode: "scrim",
          score_a: 7,
          score_b: 13,
          our_team: "A",
          winner_team: "A",
          tags: ["post-plant", "good example"],
          comments: 0,
        },
      ],
      permissions: { comment: false, manage: false },
    };
    const shown = translatePlaylist(playlist, demoTexts("fr", true, "demo-esports"));
    expect(shown.name).toBe("Post-plants réussis");
    expect(shown.description).toBe(
      "Rounds T conclus après le plant. Regardez les placements après le plant.",
    );
    expect(shown.items[0]?.tags).toEqual(["post-plant", "bon exemple"]);
    expect(translateSummary(playlist, null)).toBe(playlist);
  });
});
