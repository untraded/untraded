// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { splitTags, tagCandidates, withTag } from "@/components/teams/tag-input";

const TEAM = ["anti-eco", "Retake", "eco", "stack-B", "exec-A", "fake", "late-round"];

describe("the review's tag suggestions", () => {
  it("reads the tags typed and the one being typed", () => {
    expect(splitTags("")).toEqual({ done: [], typing: "" });
    expect(splitTags("eco, retake,  sta")).toEqual({ done: ["eco", "retake"], typing: "sta" });
    expect(splitTags("eco,,  ")).toEqual({ done: ["eco"], typing: "" });
  });

  it("offers the team's most used tags not on the round yet, whatever their case", () => {
    expect(tagCandidates("", TEAM)).toEqual(TEAM.slice(0, 6));
    expect(tagCandidates("retake, ", TEAM)).toEqual([
      "anti-eco",
      "eco",
      "stack-B",
      "exec-A",
      "fake",
      "late-round",
    ]);
  });

  it("narrows to what is being typed, anywhere in the tag", () => {
    expect(tagCandidates("fake, ec", TEAM)).toEqual(["anti-eco", "eco", "exec-A"]);
    // A whole tag of the team's counts as typed: the others are offered.
    expect(tagCandidates("ECO", TEAM)).toEqual([
      "anti-eco",
      "Retake",
      "stack-B",
      "exec-A",
      "fake",
      "late-round",
    ]);
    expect(tagCandidates("zzz", TEAM)).toEqual([]);
  });

  it("puts the tag in place of the one being typed, ready for the next", () => {
    expect(withTag("", "eco")).toBe("eco, ");
    expect(withTag("retake, st", "stack-B")).toBe("retake, stack-B, ");
    expect(withTag("Retake", "eco", TEAM)).toBe("Retake, eco, ");
  });
});
