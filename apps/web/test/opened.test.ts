// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { type Opened, stayOpened } from "../src/components/replay/opened";

const opened: Opened = { place: "m/3/me///", comment: "a", at: 900 };

describe("what a round stays opened on", () => {
  it("does not move when the comment it was opened on is deleted, or the page comes back", () => {
    // The page no longer knows it: neither its name nor its tick is sent.
    const gone = stayOpened(opened, { ...opened, comment: null, at: null }, true);
    expect([gone.place, gone.at]).toEqual([opened.place, opened.at]);
    expect(stayOpened(gone, { ...opened, comment: null, at: null }, true)).toBe(gone);
    expect(stayOpened(opened, { ...opened }, true)).toBe(opened);
  });

  it("follows another comment without making the playback again", () => {
    const next = stayOpened(opened, { ...opened, comment: "b", at: 1500 }, true);
    expect(next).toEqual({ ...opened, comment: "b" });
    // Settled: the same address again changes nothing.
    expect(stayOpened(next, { ...opened, comment: "b", at: 1500 }, true)).toBe(next);
    expect(stayOpened(next, { ...opened, comment: null, at: null }, true).comment).toBeNull();
  });

  it("opens on the other comment while the replay is on its way", () => {
    const next = { ...opened, comment: "b", at: 1500 };
    expect(stayOpened(opened, next, false)).toEqual(next);
  });

  it("opens anew on another proof or another round", () => {
    const next = { place: "m/4/me///", comment: null, at: null };
    expect(stayOpened(opened, next, true)).toBe(next);
  });
});
