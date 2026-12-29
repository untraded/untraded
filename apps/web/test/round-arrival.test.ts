// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a phone waits for on a round's page: the replay and the model, on their way with the page.
import { createTranslator } from "next-intl";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import french from "../messages/fr.json";
import { ChanceBorder } from "../src/components/replay/chance-border";
import { RoundDock } from "../src/components/replay/round-dock";
import type { RoundLabels } from "../src/components/replay/round-labels";
import { RoundWords } from "../src/components/replay/round-words";
import { ROUND_VIEW_COOKIE } from "../src/i18n/locale";
import type { MatchDetail, Me } from "../src/lib/api";
import { createController } from "../src/lib/relief/controller";
import type { Opening } from "../src/lib/relief/round";
import type { Replay } from "../src/lib/replay";
import { replaySrc } from "../src/lib/replay";
import { answerOf } from "../src/lib/round-answer";
import { roundEvents } from "../src/lib/round-events";
import { DEATH, kill, roundOf } from "./relief-fixture";

const winprob: Replay["winprob"] = {
  model: "v1",
  ticks: [640, DEATH, DEATH, 2560],
  p_ct: [0.5, 0.5, 0.3, 0],
  swings: [{ tick: DEATH, event: "kill", player: "t1", side: "T", swing: 0.2 }],
};

const now = vi.hoisted(() => ({ view: undefined as string | undefined, asked: [] as unknown[][] }));

vi.mock("react-dom", async (original) => ({
  ...(await original<typeof import("react-dom")>()),
  preload: (...asked: unknown[]) => void now.asked.push(asked),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === ROUND_VIEW_COOKIE && now.view ? { name, value: now.view } : undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
  useRouter: () => ({}),
}));
vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "fr", messages: french, namespace }),
  getLocale: async () => "fr",
  getTimeZone: async () => "Europe/Paris",
}));

const { RoundView } = await import("../src/components/replay/round-view");

/** What the server's page of a round asks the browser for, ahead of its script. */
async function preloaded(match: Partial<MatchDetail>, view?: string) {
  now.view = view;
  now.asked = [];
  await RoundView({
    match: {
      id: "a/b",
      status: "ready",
      map: "de_nuke",
      played_at: null,
      players: [],
      rounds: [{ round: 7 }],
      ...match,
    } as unknown as MatchDetail,
    me: { steam_id: "1" } as Me,
    number: 7,
    query: {},
    list: { href: "/matches", label: "Matchs" },
    matchHref: "/matches/a%2Fb",
    roundHref: (round) => `/rounds/${round}`,
  });
  return now.asked;
}

describe("a round's page on its way", () => {
  // As a plain `fetch(address)` asks: mode `cors`, credentials `same-origin`.
  const fetched = { as: "fetch", crossOrigin: "anonymous" };
  const replay = [replaySrc("a/b", 7), fetched];

  it("asks for the replay and for the model's outlines, one file a storey", async () => {
    expect(await preloaded({})).toEqual([
      replay,
      ["/relief/de_nuke.json", fetched],
      ["/relief/de_nuke_lower.json", fetched],
    ]);
    expect(await preloaded({ map: "de_mirage" })).toEqual([
      replay,
      ["/relief/de_mirage.json", fetched],
    ]);
  });

  it("leaves out what the page will not read", async () => {
    // The radar chosen last time, a map without a model, a match without rounds.
    expect(await preloaded({}, "flat")).toEqual([replay]);
    expect(await preloaded({ map: "de_unknown" })).toEqual([replay]);
    expect(await preloaded({ map: null })).toEqual([replay]);
    expect(await preloaded({ rounds: [] }, "flat")).toEqual([]);
  });

  it("says the sentence, the points and the curve from the replay alone, without a stage", () => {
    const round = roundOf({ winprob }, { me: "me", start: DEATH - 320, event: DEATH });
    const controller = createController(round);
    const { page } = french.viewer;
    const labels = {
      answer: page.answer,
      points: { one: "point", other: "points" },
      shot: "{weapon}, {metres}",
      shotHead: "{weapon}, {metres}",
      killedBy: page.killedBy,
      momentAt: french.viewer.momentAt,
      weapons: {},
    } as unknown as RoundLabels;
    const draw = (playing: boolean) =>
      renderToStaticMarkup(
        createElement(RoundWords, {
          controller,
          answer: answerOf(round, { proof: true }),
          chosen: null,
          playing,
          name: null,
          proof: true,
          apart: true,
          lost: false,
          labels,
          locale: "fr",
          tools: null,
        }),
      );
    const words = draw(false);
    expect(words).toContain("Tes chances passent de 50 à 30");
    // Of which instant it speaks, since the picture moves on without it; quieter while it does.
    expect(words).toMatch(/>À \d:\d\d\u00a0:<\/span> /);
    const quiet = /<p class="[^"]*font-medium[^"]*text-muted-foreground/;
    expect(words).not.toMatch(quiet);
    expect(draw(true)).toMatch(quiet);
    expect(words).toMatch(/−20[\s\S]*points/);
    expect(words).not.toContain("data-waiting");
    const curve = renderToStaticMarkup(
      createElement(ChanceBorder, {
        drawn: {
          round,
          side: "CT",
          events: roundEvents(round),
          names: { own: "own", other: "other" },
        },
        label: "time",
        none: "none",
        slider: { current: null },
        head: { current: null },
        onSeek: () => {},
        onShow: () => {},
      }),
    );
    expect(curve).toMatch(/<path d="M0\.0,50\.0L/);
    expect(curve).toMatch(/bottom:clamp\(0\.625rem, ?30\.0%/);
    controller.destroy();
  });

  it("names who shot with the weapon, when the sentence is about the teammate", () => {
    const { page } = french.viewer;
    const say = (opening: Partial<Opening>, name: string | null = null, change = {}) => {
      const round = roundOf(change, { me: "me", start: DEATH - 320, event: DEATH, ...opening });
      const labels = { ...page, weapons: {} } as unknown as RoundLabels;
      return renderToStaticMarkup(
        createElement(RoundWords, {
          controller: null,
          answer: answerOf(round, { proof: true }),
          chosen: null,
          playing: false,
          name,
          proof: true,
          apart: true,
          lost: false,
          labels,
          locale: "fr",
          tools: null,
        }),
      ).replaceAll("\u00a0", " ");
    };
    expect(say({})).toContain("name of t1 te tue d&#x27;une balle dans la tête à 12 m (AK-47)");
    expect(say({}, "Vireo")).toContain("name of t1 tue Vireo d&#x27;une balle dans la tête à 12 m");
    const unseen = { kills: [kill(DEATH, "t1", "me", [0, 0, 0], null)] };
    expect(say({}, null, unseen)).toContain("name of t1 te tue (AK-47)");
    // The sentence names them already.
    expect(say({ distance: false })).toMatch(/>AK-47, à 12 m, dans la tête</);
  });

  it("says in words that a round has no curve, without an empty figure", () => {
    const draw = (chances: Replay["winprob"]) => {
      const controller = createController(roundOf({ winprob: chances }));
      const drawn = renderToStaticMarkup(
        createElement(RoundDock, {
          controller,
          events: [],
          side: "CT",
          names: { own: "Ton équipe", other: "Terroristes" },
          you: true,
          storeys: false,
          openView: "moment",
          onView: () => {},
          onShow: () => {},
          labels: { ...french.viewer.page, ...french.viewer } as unknown as RoundLabels,
          locale: "fr",
          marks: null,
        }),
      );
      controller.destroy();
      return drawn;
    };
    const none = french.viewer.page.noCurve;
    expect(draw(winprob)).toMatch(/<strong[\s\S]*Chance :/);
    expect(draw(winprob)).not.toContain(none);
    expect(draw(null)).toContain(none);
    expect(draw(null)).not.toMatch(/<strong|Chance/);
    // Over the timeline, never on it: its marks and its head start under the words.
    expect(draw(null)).toMatch(new RegExp(`${none}</p><div class="[^"]*top-5"><svg`));
    expect(draw(winprob)).toMatch(/<div class="[^"]*top-0"><svg/);
  });

  it("says whose chance the figure is on a phone too, whatever the curve writes", () => {
    const text = (own: string) =>
      renderToStaticMarkup(
        createElement(RoundDock, {
          controller: null,
          events: [],
          side: "CT",
          names: { own, other: "En face (T)" },
          you: true,
          storeys: false,
          openView: "moment",
          onView: () => {},
          onShow: () => {},
          labels: {
            sides: { CT: "Antiterroristes", T: "Terroristes" },
            yourTeam: "Ton équipe",
          } as unknown as RoundLabels,
          locale: "fr",
          marks: null,
        }),
      );
    // The side is told by its form there.
    const own = text("Ton équipe (CT)");
    expect(own).toMatch(/sr-only">Ton équipe \(CT\)<[\s\S]*md:hidden">Ton équipe</);
    // Too long for the column: its two letters.
    expect(text("Antiterroristes")).toMatch(/sr-only">Antiterroristes<[\s\S]*md:hidden">CT</);
  });
});
