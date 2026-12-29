// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { listOf, whyOtherModes } from "../src/lib/reference";

describe("whyOtherModes", () => {
  it("tells players of another mode from those of the session's", () => {
    expect(whyOtherModes({ kind: "level", modes: ["faceit"] }, ["premier"])).toBe("level");
    expect(whyOtherModes({ kind: "level", modes: ["faceit"] }, ["premier", "faceit"])).toBeNull();
    expect(whyOtherModes({ kind: "level", modes: [] }, ["premier"])).toBeNull();
  });

  it("says nothing when the session is compared like for like", () => {
    expect(whyOtherModes({ kind: "self", modes: ["faceit"] }, ["faceit"])).toBeNull();
    expect(whyOtherModes({ kind: "level", modes: ["faceit"] }, ["faceit"])).toBeNull();
    expect(whyOtherModes({ kind: "none", modes: [] }, ["faceit"])).toBeNull();
  });

  it("tells too few matches of the mode from a session that mixes modes", () => {
    expect(whyOtherModes({ kind: "self", modes: ["faceit", "premier"] }, ["faceit"])).toBe("mode");
    // Only Premier matches before a first FACEIT session.
    expect(whyOtherModes({ kind: "self", modes: ["premier"] }, ["faceit"])).toBe("mode");
    expect(whyOtherModes({ kind: "self", modes: ["faceit"] }, ["premier", "faceit"])).toBe(
      "session",
    );
  });

  it("says nothing when the modes are not known", () => {
    expect(whyOtherModes({ kind: "self", modes: [] }, ["faceit"])).toBeNull();
    expect(whyOtherModes({ kind: "self" }, ["faceit"])).toBeNull();
    expect(whyOtherModes({ kind: "self", modes: ["faceit", "premier"] }, undefined)).toBeNull();
  });
});

describe("listOf", () => {
  it("joins the modes in the reader's language", () => {
    expect(listOf(["FACEIT"], "en")).toBe("FACEIT");
    expect(listOf(["Premier", "FACEIT"], "en")).toBe("Premier and FACEIT");
    expect(listOf(["Premier", "FACEIT"], "fr")).toBe("Premier et FACEIT");
  });
});
