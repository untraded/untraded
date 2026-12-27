// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  afterError,
  faceitMatchId,
  formClosed,
  fromLocalInput,
  guessPlayedAt,
  isDemoName,
  refusedHere,
  sameFile,
  sendError,
  startsLikeADemo,
  tally,
  toLocalInput,
} from "../src/lib/upload";

describe("upload", () => {
  it("says why the form is closed, and only then", () => {
    for (const refusal of ["consent", "quota", "disk_full"] as const) {
      expect(formClosed(refusal)).toBe(refusal);
    }
    for (const refusal of ["busy", "off", null, undefined] as const) {
      expect(formClosed(refusal)).toBeNull();
    }
  });

  it("knows a demo by its name", () => {
    expect(isDemoName("1-abc-de_mirage.dem.zst")).toBe(true);
    expect(isDemoName("match730.DEM.BZ2")).toBe(true);
    expect(isDemoName("scrim.dem")).toBe(true);
    expect(isDemoName("scrim.dem.gz")).toBe(true);
    expect(isDemoName("demo.zip")).toBe(false);
    expect(isDemoName("notes.zst")).toBe(false);
  });

  it("knows a demo by its first bytes", () => {
    const demo = new TextEncoder().encode("PBDEMS2\0");
    expect(startsLikeADemo("scrim.dem", demo)).toBe(true);
    expect(startsLikeADemo("1-abc.dem.zst", new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 1]))).toBe(
      true,
    );
    expect(startsLikeADemo("scrim.dem.gz", demo)).toBe(false);
    expect(startsLikeADemo("scrim.dem", demo.slice(0, 7))).toBe(false);
    expect(startsLikeADemo("notes.txt", demo)).toBe(false);
  });

  it("reads the FACEIT match id from a file name", () => {
    expect(faceitMatchId("1-0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d-1-1.dem.zst")).toBe(
      "1-0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d",
    );
    expect(faceitMatchId("1-0A1B2C3D-4E5F-6A7B-8C9D-0E1F2A3B4C5D.dem")).toBe(
      "1-0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d",
    );
    expect(faceitMatchId("match730_003700.dem.bz2")).toBeNull();
    expect(faceitMatchId("1-abc-de_mirage.dem.zst")).toBeNull();
  });

  it("guesses when the match started, never in the future", () => {
    const end = Date.parse("2026-10-25T21:00:00Z");
    expect(guessPlayedAt(end, end + 1000).toISOString()).toBe("2026-10-25T20:15:00.000Z");
    expect(guessPlayedAt(end + 3_600_000, end).toISOString()).toBe("2026-10-25T20:15:00.000Z");
  });

  it("refuses a file before sending it", () => {
    expect(refusedHere("a.dem", 10, 10)).toBeNull();
    expect(refusedHere("a.dem.zst", 11, 10)).toBe("too_large");
    expect(refusedHere("a.zip", 11, 10)).toBe("not_a_demo");
  });

  it("knows the same file chosen twice", () => {
    const file = (name: string, body: string, lastModified: number) =>
      new File([body], name, { lastModified });
    expect(sameFile(file("a.dem", "x", 1), file("a.dem", "x", 1))).toBe(true);
    expect(sameFile(file("a.dem", "x", 1), file("b.dem", "x", 1))).toBe(false);
    expect(sameFile(file("a.dem", "x", 1), file("a.dem", "xy", 1))).toBe(false);
    expect(sameFile(file("a.dem", "x", 1), file("a.dem", "x", 2))).toBe(false);
  });

  it("knows what a failed send means for the files after it", () => {
    expect(afterError("not_a_demo")).toBe("refused");
    expect(afterError("too_large")).toBe("refused");
    expect(afterError("unread")).toBe("refused");
    expect(afterError("signed_out")).toBe("stop");
    expect(afterError("date")).toBe("skip");
    expect(afterError("unknown")).toBe("skip");
    expect(afterError("busy")).toBe("hold");
    for (const error of ["quota", "consent", "off", "disk_full", "network", "forbidden"] as const) {
      expect(afterError(error)).toBe("stop");
    }
  });

  it("counts how the files ended", () => {
    const states = ["received", "refused", "received", "ready"] as const;
    expect(tally(states.map((state) => ({ state })))).toEqual({
      received: 2,
      refused: 1,
      unsent: 1,
    });
    expect(tally([])).toEqual({ received: 0, refused: 0, unsent: 0 });
  });

  it("goes to and from a datetime-local value in the browser's zone", () => {
    const date = new Date(2026, 9, 25, 20, 5);
    expect(toLocalInput(date)).toBe("2026-10-25T20:05");
    expect(fromLocalInput("2026-10-25T20:05")).toBe(date.toISOString());
    expect(fromLocalInput("")).toBeNull();
    expect(fromLocalInput("25/10/2026")).toBeNull();
  });

  it("reads why a send failed", () => {
    expect(sendError(422, '{"detail":{"reason":"not_a_demo"}}')).toBe("not_a_demo");
    expect(sendError(429, '{"detail":{"reason":"busy"}}')).toBe("busy");
    expect(sendError(429, '{"detail":{"reason":"quota"}}')).toBe("quota");
    expect(sendError(422, '{"detail":{"field":"played_at"}}')).toBe("date");
    expect(sendError(413, "")).toBe("too_large");
    expect(sendError(507, '{"detail":{"reason":"disk_full"}}')).toBe("disk_full");
    expect(sendError(503, '{"detail":"uploads are off here"}')).toBe("off");
    expect(sendError(502, '{"detail":"the API did not answer"}')).toBe("network");
    expect(sendError(0, "")).toBe("network");
    expect(sendError(500, "oops")).toBe("unknown");
    expect(sendError(401, '{"detail":"not signed in"}')).toBe("signed_out");
    // A team's upload (E4).
    expect(sendError(409, '{"detail":{"reason":"not_enough_roster"}}')).toBe("not_enough_roster");
    expect(sendError(409, '{"detail":{"reason":"roster_not_agreed"}}')).toBe("roster_not_agreed");
    expect(sendError(403, '{"detail":{"reason":"team_consent_required"}}')).toBe(
      "team_consent_required",
    );
    expect(sendError(403, '{"detail":{"reason":"forbidden"}}')).toBe("forbidden");
    expect(sendError(404, '{"detail":{"reason":"team_not_found"}}')).toBe("team_not_found");
    expect(sendError(403, '{"detail":"demo"}')).toBe("forbidden");
  });
});
