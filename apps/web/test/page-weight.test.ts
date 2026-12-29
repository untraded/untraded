// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a page weighs, so that it does not grow back: the report's folded parts, drawn by the dozen
// and sent whole, and the compression of a page sent in pieces.

import { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { Socket } from "node:net";
import { Writable } from "node:stream";
import { gzipSync } from "node:zlib";
import { createTranslator } from "next-intl";
import { createElement, type FunctionComponent } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { MatchDetail, SessionReport } from "@/lib/api";
import messages from "../messages/en.json";

/** What each client component was given: the page sends it again beside its markup. Not the rounds of
 * a match (`cells`): drawn once, over the first finding. */
const given: Record<string, number[]> = { RoundStrips: [], RoundLinks: [], MetricGaps: [] };
const weighed =
  (name: string, Component: FunctionComponent<object>): FunctionComponent<object> =>
  (props) => {
    given[name]?.push(
      JSON.stringify(props, (key, value) => (key === "cells" ? null : value)).length,
    );
    return createElement(Component, props);
  };
vi.mock("@/components/round-strip", async (original) => {
  const { RoundStrips, RoundLinks } = await original<typeof import("@/components/round-strip")>();
  return {
    RoundStrips: weighed("RoundStrips", RoundStrips as FunctionComponent<object>),
    RoundLinks: weighed("RoundLinks", RoundLinks as FunctionComponent<object>),
  };
});
vi.mock("@/components/metric-gaps", async (original) => {
  const { MetricGaps } = await original<typeof import("@/components/metric-gaps")>();
  return { MetricGaps: weighed("MetricGaps", MetricGaps as FunctionComponent<object>) };
});
vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages, namespace }),
  getLocale: async () => "en",
  getTimeZone: async () => "UTC",
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("@/app/actions", () => ({ setTone: "/tone", vote: "/vote" }));
const MATCH = {
  id: "00000000-0000-0001-0000-000000000001",
  map: "de_nuke",
  score_a: 13,
  score_b: 11,
  my_team: "A",
  rounds: Array.from({ length: 24 }, (_, i) => ({
    round: i + 1,
    ct_team: i < 12 ? "A" : "B",
    winner_team: i % 2 ? "A" : "B",
    is_overtime: false,
  })),
} as unknown as MatchDetail;
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  findMatch: async () => MATCH,
}));

const { Report } = await import("@/components/report");
const { flushLightly } = await import("@/lib/light-flush");

const finding = (id: number) => ({
  id: `finding-${id}`,
  rule_id: "trade.slow_trades",
  priority: id,
  args: {
    unit: "count",
    basis: "per_round",
    session: 0.41,
    reference: 0.29,
    events: 5,
    rounds_touched: 9,
    rounds_lost: 7,
    actions: ["adjust.trade_distance"],
    strong: false,
  },
  evidence: [3, 5, 8, 15, 21].map((round) => ({
    match_id: MATCH.id,
    round,
    tick: round * 5000,
    goto_tick: round * 5000 - 320,
    map: MATCH.map,
    side: "CT",
  })),
  my_vote: null,
});
const METRICS = 80;
const report = (findings: number, metrics: number) =>
  ({
    id: "00000000-0000-0002-0000-000000000001",
    started_at: "2026-12-22T20:00:00Z",
    ended_at: "2026-12-22T22:00:00Z",
    matches: 1,
    rounds: 24,
    wins: 1,
    losses: 0,
    ties: 0,
    modes: ["premier"],
    advice: [finding(1)],
    other_findings: Array.from({ length: findings }, (_, i) => finding(i + 2)),
    follow_up: [],
    headlines: [],
    reference: {
      kind: "self",
      enough: true,
      matches: 14,
      rounds: 300,
      since: "2026-12-01",
      until: "2026-12-21",
    },
    match_list: [
      { id: MATCH.id, map: MATCH.map, played_at: "2026-12-22T20:00:00Z", status: "ready" },
    ],
    metrics: Array.from({ length: metrics }, (_, i) => ({
      metric_id: `base.metric_${i}`,
      name: `A metric of the match, ${i}`,
      unit: "count",
      basis: "per_round",
      better: "higher",
      session: 0.41 + i / 7,
      reference: 0.39 + i / 7,
      reference_p10: 0.21 + i / 7,
      reference_p90: 0.67 + i / 7,
      delta: 0.02,
      cases: null,
    })),
  }) as unknown as SessionReport;
const weigh = async (findings: number, metrics = 1) => {
  for (const sizes of Object.values(given)) sizes.length = 0;
  const { prelude } = await prerender(
    createElement(Report, { report: report(findings, metrics), back: true, me: null }),
  );
  return new Response(prelude).text();
};

/** In characters. A finding here has five rounds to review, on one match. The first one draws the
 * match (`strip`); each one after it only links its rounds (`links`). */
const BUDGET = { finding: 14_000, strip: 2_000, links: 1_500, metric: 330 };

describe("a report's folded parts", () => {
  it("keep a finding light, in the markup and in what its rounds are given", async () => {
    const few = await weigh(1);
    expect(given.RoundLinks).toHaveLength(1);
    const many = await weigh(11);
    // The rounds of each finding are there to be weighed, and the match drawn once for them all.
    expect(given.RoundLinks).toHaveLength(11);
    expect(given.RoundStrips).toHaveLength(1);
    expect((many.length - few.length) / 10).toBeLessThan(BUDGET.finding);
    expect(Math.max(...(given.RoundStrips ?? []))).toBeLessThan(BUDGET.strip);
    expect(Math.max(...(given.RoundLinks ?? []))).toBeLessThan(BUDGET.links);
  });

  it("keep eighty metrics light in what the page is given for them", async () => {
    await weigh(0, METRICS);
    const [size = Number.POSITIVE_INFINITY] = given.MetricGaps ?? [];
    expect(size / METRICS).toBeLessThan(BUDGET.metric);
  });
});

describe("a page sent in pieces", () => {
  /** The bytes Next.js puts on the wire for `pieces`, each one flushed. */
  const sent = async (pieces: string[]) => {
    const compression = createRequire(import.meta.url)("next/dist/compiled/compression")();
    const request = new IncomingMessage(new Socket());
    request.method = "GET";
    request.headers = { "accept-encoding": "gzip" };
    const response = new ServerResponse(request);
    let size = 0;
    const done = new Promise<number>((resolve) => {
      const wire = new Writable({
        write(chunk: Buffer, _encoding, next) {
          size += chunk.length;
          next();
        },
      });
      response.assignSocket(wire as Socket);
      response.on("finish", () => resolve(size));
    });
    compression(request, response, () => {});
    response.setHeader("Content-Type", "text/html");
    for (const piece of pieces) {
      response.write(piece);
      (response as ServerResponse & { flush: () => void }).flush();
      await new Promise((next) => setImmediate(next));
    }
    response.end();
    return done;
  };

  it("weighs about what it does in one", async () => {
    // Enough findings to fill the pieces, each one being light.
    const page = await weigh(30);
    const pieces = page.match(/.{1,4000}/gs) ?? [];
    expect(pieces.length).toBeGreaterThan(20);
    const before = await sent(pieces);
    flushLightly();
    const after = await sent(pieces);
    const whole = gzipSync(page).length;
    expect(before).toBeGreaterThan(whole * 1.5);
    expect(after).toBeLessThan(whole * 1.35);
    // What it draws is long to draw on a busy computer; it is weighed, not timed.
  }, 30_000);
});
