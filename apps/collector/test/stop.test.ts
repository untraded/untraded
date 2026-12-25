// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { stopper } from "../src/stop.js";

const soon = () => new Promise((done) => setTimeout(done, 10));

/** A renewal or a write (`settled`) and a late answer (`closed`) that end when told to. */
function running() {
  const done: string[] = [];
  const end = { work: () => {}, session: () => {} };
  const work = new Promise<void>((resolve) => {
    end.work = resolve;
  });
  const session = new Promise<void>((resolve) => {
    end.session = resolve;
  });
  const exits: number[] = [];
  const stop = stopper(
    { settled: () => work },
    { endRound: (keep) => void done.push(`endRound ${keep}`), closed: () => session },
    (code) => exits.push(code),
  );
  return { stop, end, exits, done };
}

describe("stopper", () => {
  it("leaves at once when nothing is under way", async () => {
    const { stop, end, exits } = running();
    end.work();
    end.session();
    await stop("SIGTERM");
    expect(exits).toEqual([143]);
  });

  it("waits for a renewal or a write, then for the session to close", async () => {
    const { stop, end, exits, done } = running();
    const stopped = stop("SIGTERM");
    await soon();
    expect([exits, done]).toEqual([[], []]);
    end.work();
    await soon();
    expect([exits, done]).toEqual([[], ["endRound false"]]);
    end.session();
    await stopped;
    expect(exits).toEqual([143]);
  });

  it("does not wait after a second signal", async () => {
    const { stop, exits } = running();
    void stop("SIGINT");
    await stop("SIGINT");
    expect(exits).toEqual([130]);
  });
});
