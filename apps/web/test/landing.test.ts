// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { betaNote, freeAnswer, HERO, SAMPLE, sampleFacts, sampleHalves } from "../src/lib/landing";
import { pose, viewOf } from "../src/lib/relief/camera";
import { floorOf, type ModelData, modelMesh } from "../src/lib/relief/model";
import { aliveAt, reliefRound } from "../src/lib/relief/round";
import { shotsOf } from "../src/lib/relief/shots";
import type { Replay } from "../src/lib/replay";
import { answerOf } from "../src/lib/round-answer";

const PUBLIC = fileURLToPath(new URL("../public", import.meta.url));

describe("the round of the first screen", () => {
  const read = <T>(file: string) => JSON.parse(readFileSync(`${PUBLIC}${file}`, "utf8")) as T;
  const replay = read<Replay>(HERO.src);
  const round = reliefRound(replay, { me: HERO.me, start: HERO.start, event: HERO.event });
  if (!round) throw new Error("no round");

  it("is the death the page tells: when, how far, and from whom", () => {
    expect(replay).toMatchObject({ map: HERO.map, round: HERO.round, match_id: "sample" });
    expect(round.moment).toMatchObject({ kind: "death", tick: HERO.event, from: HERO.start });
    expect(round.death?.mate?.name).toBe(HERO.mate);
    // The caption: who kills them, how many were left on each side, and that the others win.
    const named = (id?: string | null) => replay.players.find((p) => p.steamid === id);
    const kill = replay.kills.find((k) => k.victim === HERO.me && k.tick === HERO.event);
    expect(named(kill?.attacker)?.name).toBe(HERO.killer);
    const [side, other] =
      named(HERO.me)?.side === "CT" ? (["CT", "T"] as const) : (["T", "CT"] as const);
    const alive = aliveAt(round, HERO.event - 1);
    expect([alive[side], alive[other]]).toEqual([HERO.mine, HERO.theirs]);
    expect(replay.winner_side).toBe(other);
    expect(Math.floor(round.death?.mate?.metres ?? 0)).toBe(HERO.metres);
    // "Nobody trades you": the round's own page says so too.
    expect(answerOf(round, { proof: true }).parts[0]?.key).toBe("near");
    // The replay goes past where the playback stops.
    expect(round.end).toBeGreaterThan(round.moment.until);
  });

  it("has its answer drawn where the model will draw it, on the still picture", () => {
    const model = read<ModelData>(`/relief/${HERO.map}.json`);
    const [x0, y0, x1, y1] = model.box;
    const centre: [number, number] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const floor = floorOf(modelMesh(model), [x1 - x0, y1 - y0]);
    // The picture's own shot (`relief/bake/still-page.ts`), and the model's on the whole map.
    const still = pose({
      x: centre[0],
      y: centre[1],
      yaw: -24,
      pitch: 44,
      wide: (x1 - x0) * 1.06,
      tall: (y1 - y0) * 1.06,
      pool: 460,
    });
    const framing = { shift: [0, 0] as [number, number], scale: 1, line: 1.5 };
    const shot = shotsOf(round, model.box, framing).of("map", round.moment, HERO.event, false);
    expect(shot).toEqual(still);
    const { matrix: m } = viewOf(still, 720 / 600, centre);
    const seen = (spot: { x: number; y: number } | undefined) => {
      if (!spot) throw new Error("nobody there");
      const [px, py] = round.frame.toPixel(spot.x, spot.y);
      const at = [px - centre[0], floor(px - centre[0], py - centre[1]), py - centre[1], 1];
      const row = (r: number) => at.reduce((sum, v, c) => sum + v * (m[4 * c + r] ?? 0), 0);
      return [((row(0) / row(3) + 1) / 2) * 100, ((1 - row(1) / row(3)) / 2) * 100];
    };
    for (const [spot, at] of [
      [round.death?.at, HERO.at],
      [round.death?.mate?.at, HERO.mateAt],
    ] as const) {
      const [x = 0, y = 0] = seen(spot);
      expect(Math.abs(x - at[0])).toBeLessThan(0.6);
      expect(Math.abs(y - at[1])).toBeLessThan(0.6);
    }
  });

  it("says nothing of the match it was cut from", () => {
    expect(replay.start_tick).toBe(0);
    expect(replay.ticks[0]).toBe(0);
    expect(replay.grenades.map((g) => g.id)).toEqual(replay.grenades.map((_, i) => i + 1));
    expect(replay.players.map((p) => p.steamid)).toEqual(
      replay.players.map((_, i) => String(i + 1)),
    );
  });

  it("weighs little, and is said in both languages", () => {
    expect(readFileSync(`${PUBLIC}${HERO.src}`).length).toBeLessThan(40 * 1024);
    for (const { landing } of [english, french]) {
      expect(landing.model.answer).toContain("{metres}");
      expect(landing.model.real).toContain("{map}");
      expect(landing.model.outcome).toContain("{killer}");
    }
  });
});

describe("the example priority", () => {
  it("is a match that can be played: twelve rounds a side, over at thirteen", () => {
    const [first = [], second = []] = sampleHalves();
    expect(first).toHaveLength(12);
    expect(new Set(first.map((r) => r.side))).toEqual(new Set(["CT"]));
    expect(new Set(second.map((r) => r.side))).toEqual(new Set(["T"]));
    const { wins, losses } = sampleFacts();
    expect(Math.max(wins, losses)).toBe(13);
    expect(Math.min(wins, losses)).toBeLessThan(12);
    // The winners take the last round.
    expect(second.at(-1)?.won).toBe(wins > losses);
  });

  it("says what its rounds say", () => {
    const facts = sampleFacts();
    expect(facts.events).toBe(SAMPLE.marked.length);
    expect(facts.lost).toBe(7);
    expect(facts.perRound).toBeCloseTo(0.41, 2);
    expect(facts.perRound).toBeGreaterThan(SAMPLE.reference);
  });

  it("uses the report's own words", () => {
    for (const messages of [english, french]) {
      expect(messages.advice.rules.trade.untraded_deaths.coach).toContain("{events}");
      expect(messages.actions.adjust.trade_distance.how).toBeTruthy();
    }
    expect(SAMPLE.rule).toBe("trade.untraded_deaths");
    expect(SAMPLE.action).toBe("adjust.trade_distance");
  });
});

describe("the first screen", () => {
  it("says what a trade is in its own words", () => {
    expect(french.landing.trade).toMatch(/« non tradé ».*personne ne tue ton tueur à temps/);
    expect(english.landing.trade).toMatch(/nobody kills your killer in time/);
  });
});

describe("the pictures of `showcase/`", () => {
  it("are those the repository's README shows, no more", () => {
    const readme = readFileSync(`${PUBLIC}/../../../README.md`, "utf8");
    const shown = [...readme.matchAll(/public\/showcase\/([\w-]+\.webp)/g)].map((m) => m[1]);
    expect(readdirSync(`${PUBLIC}/showcase`).sort()).toEqual([...new Set(shown)].sort());
  });
});

describe("betaNote", () => {
  const cases = [
    [{ mode: "invite", full: false }, true, "betaNote"],
    [{ mode: "invite", full: false }, false, "betaOnly"],
    [{ mode: "open", full: false }, true, "betaOpenNote"],
    [{ mode: "open", full: false }, false, "betaOpen"],
    [{ mode: "open", full: true }, true, "betaFullNote"],
    [{ mode: "open", full: true }, false, "betaFull"],
    [{ mode: null, full: false }, true, "demoNote"],
  ] as const;

  it.each(cases)("%o with the demo %s: %s", (signup, demo, key) => {
    expect(betaNote(signup, demo)).toBe(key);
    expect(english.landing[key]).toBeTruthy();
    expect(french.landing[key]).toBeTruthy();
  });

  it("claims nothing when the API did not say", () => {
    expect(betaNote({ mode: null, full: false }, false)).toBeNull();
    // The demo's own sentence, as the other notes start.
    for (const { landing } of [english, french]) {
      expect(landing.betaNote.startsWith(`${landing.demoNote} `)).toBe(true);
      expect(landing.faq.freeAnswerUnknown).not.toMatch(/invit|open and|ouverte et/);
    }
    expect(freeAnswer(null)).toBe("faq.freeAnswerUnknown");
    expect(freeAnswer("invite")).toBe("faq.freeAnswer");
    expect(freeAnswer("open")).toBe("faq.freeAnswerOpen");
  });
});
