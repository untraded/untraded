// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import Link from "next/link";
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
} from "react";
import { preload } from "react-dom";
import { readColors, watchTheme } from "@/components/replay/colors";
import { PRESS } from "@/components/replay/round-layout";
import { Shape } from "@/components/replay/shapes";
import { RowsWaiting } from "@/components/replay/waiting";
import { ResultMark } from "@/components/round-mark";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { type PluralLabel, pluralLabel, shortDay } from "@/lib/format";
import { roundHref } from "@/lib/match";
import { drawnAt, fitRadar, radarRatio, sizeOf } from "@/lib/radar-fit";
import {
  BOMB_SECONDS,
  clockText,
  type Level,
  ROUND_SECONDS,
  radarSrc,
  TWO_LEVELS,
} from "@/lib/replay";
import {
  type Anchor,
  type Camp,
  type Events,
  elapsedText,
  emptyReason,
  eventsOf,
  type GrenadeKind,
  handlesOf,
  leadTick,
  type Mark,
  marksBefore,
  marksOf,
  marksUpTo,
  nearest,
  type OverlayRound,
  onLevel,
  openingLevel,
  openingMemory,
  opensAt,
  type Place,
  pick,
  playedTo,
  readOverlay,
  spotsAt,
  standing,
  stepEvent,
  type TeamRoundOverlay,
  tellRound,
  tickAt,
  turnTo,
  WINDOWS,
} from "@/lib/team-overlay";
import { type RadarShow, roundKey } from "@/lib/team-rounds";
import { AddressLink } from "./address-link";
import { type Form, reachOf } from "./overlay-form";
import { BAND, INSTEAD, LIST, LIST_BODY, MAP, RADAR, ROUNDS } from "./overlay-layout";
import { OverlayRounds, type RowWords } from "./overlay-rounds";
import type { OverlayScene } from "./overlay-scene";
import { useAddress } from "./use-address";

/** The `teamOverlay` messages, as written: this component fills in their numbers. */
export type OverlayLabels = typeof import("../../../messages/en.json")["teamOverlay"];

/** The three views of the radar; the grenades are then shown one kind at a time. */
const GROUPS = ["positions", "grenades", "kills"] as const;
const KINDS: readonly GrenadeKind[] = ["smoke", "flash", "he", "fire"];
const NO_MARKS: readonly Mark[] = [];
const CAMPS: readonly Camp[] = ["us", "them", "both"];
const ANCHORS: readonly Anchor[] = ["start", "plant"];
const LEVELS: readonly Level[] = ["upper", "lower"];
/** How far from a dot a click still means it, in pixels of the screen: a mouse, a finger. */
const REACH = { mouse: 12, touch: 24 };
/** Two clicks this close, in pixels of the screen, are at the same place. */
const SAME_PLACE = { mouse: 6, touch: 16 };
/** How often the counts and the time in words follow the playback, in ms. */
const WORDS_EVERY = 100;

/** The drawing's code, PixiJS with it: never imported statically, so it stays out of the page. */
const loadScene = () => import("./overlay-scene");

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

/** One choice among a few, the current one underlined, after its name when it is `shown`. */
function Choices<T extends string>({
  legend,
  shown = false,
  options,
  value,
  onChange,
}: {
  legend: string;
  shown?: boolean;
  options: readonly { value: T; label: ReactNode; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="m-0 inline-flex shrink-0 items-center">
      <legend className="sr-only">{legend}</legend>
      {shown && (
        <span aria-hidden="true" className="mr-1 text-xs text-muted-foreground">
          {legend}
        </span>
      )}
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className={cn(PRESS, "text-[0.8125rem] lg:px-2.5")}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * A team's filtered rounds of one map laid over each other on its radar, lined up on the start of
 * the rounds or on the plant (`opens`). One view at a time (`show`, kept in the address): the
 * positions, a dot per player alive with the last seconds of their way, all at the instant of the
 * slider; or the grenades of one kind, or the kills and the deaths, from what the rounds are lined
 * up on to that instant. A click on the radar, or the list beside, chooses a round, which stands
 * out; its link opens its page at this instant, or a little before the kill or the grenade
 * chosen. It is laid out by the page's grid (`overlay-layout.ts`). Nobody is named.
 */
export function RoundOverlay({
  slug,
  map,
  path,
  expected,
  opens,
  show: asked,
  sides,
  labels,
  words,
  locale,
  timeZone,
}: {
  slug: string;
  map: string;
  /** Where the rounds are asked for (`overlayPath`): the filters are in it. */
  path: string;
  /** How many rounds should come, for the wait. */
  expected: number;
  /** What the rounds are lined up on at first (`openingAnchor`). */
  opens: Anchor;
  /** What the address asks to show. */
  show: RadarShow;
  /** The same page on one of our sides, when the filters keep both. */
  sides: { CT: string; T: string } | null;
  labels: OverlayLabels;
  words: RowWords;
  locale: Locale;
  timeZone: string;
}) {
  const { ask } = useAddress();
  // Shown at once; the address, and the filters' links with it, follow.
  const [show, setShow] = useOptimistic(asked);
  const [answer, setAnswer] = useState<{
    path: string;
    found: TeamRoundOverlay | "busy" | "failed";
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [noGraphics, setNoGraphics] = useState(false);
  const [anchor, setAnchor] = useState<Anchor>(opens);
  const [time, setTime] = useState(opensAt(opens, asked));
  /** The time the slider tells to screen readers: the playback does not move it. */
  const [toldTime, setToldTime] = useState(time);
  const [playing, setPlaying] = useState(false);
  const [camp, setCamp] = useState<Camp>("us");
  const [level, setLevel] = useState<Level>("upper");
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  /** The round with the keyboard's focus in the list: it stands out before it is chosen. */
  const [focusKey, setFocusKey] = useState<string | null>(null);
  /** The kill or the grenade chosen in the round chosen (`Mark.event`). */
  const [eventKey, setEventKey] = useState<string | null>(null);
  /** How many times "previous" or "next" was used: each is told to screen readers. */
  const [steps, setSteps] = useState(0);

  const host = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLSpanElement>(null);
  const done = useRef<HTMLSpanElement>(null);
  const scene = useRef<OverlayScene | null>(null);
  const timeRef = useRef(time);
  const playRef = useRef(playing);
  /** The last click on the radar, to go through the rounds under it. */
  const clicked = useRef<{ x: number; y: number } | null>(null);
  /** What the radar was last pressed with: not every browser says it on the click itself. */
  const pressedWith = useRef<"mouse" | "touch">("mouse");
  /** What the time and the level shown were set for: the player's own choice stays after that. */
  const openedFor = useRef<{ anchor: Anchor; map: string } | null>(null);
  /** The level was chosen by hand: it stays, whatever is shown. */
  const levelPicked = useRef(false);
  /** The level waits for the rounds: another view was asked for while they were on their way. */
  const levelDue = useRef(false);
  /** What the time and the choices below were set for: the view shown, and those before it. */
  const memory = useRef(openingMemory(asked));
  /** Asks for a frame: a redraw when paused, the loop's start when playing. */
  const wake = useRef<() => void>(() => {});

  // Rounds asked for with other filters are not these ones.
  const found = answer?.path === path ? answer.found : null;
  const data = found !== null && typeof found !== "string" ? found : null;
  const rounds: readonly OverlayRound[] = useMemo(() => data?.rounds ?? [], [data]);
  // The answer's own map: the positions are in its pixels.
  const shownMap = data?.map ?? map;
  const { length } = WINDOWS[anchor];
  const leveled = <P extends Place>(places: readonly P[]) =>
    data?.levels ? places.filter((place) => onLevel(place, level)) : places;

  // The radar and the drawing's code, fetched while the rounds are.
  preload(radarSrc(map, "upper"), { as: "fetch", crossOrigin: "anonymous" });
  if (TWO_LEVELS.has(map)) {
    preload(radarSrc(map, "lower"), { as: "fetch", crossOrigin: "anonymous" });
  }

  // Every chosen or focused round is found again by its key: other filters may still keep it.
  const indexOf = useMemo(() => new Map(rounds.map((r, i) => [roundKey(r), i])), [rounds]);
  const chosenAt = chosenKey === null ? null : (indexOf.get(chosenKey) ?? null);
  const focusAt = focusKey === null ? null : (indexOf.get(focusKey) ?? null);
  const chosen = chosenAt === null ? null : (rounds[chosenAt] ?? null);
  // Every kill or grenade to show, at any time; then those up to the instant shown.
  const marks = useMemo(
    () => (show === "positions" ? NO_MARKS : marksOf(rounds, show, { anchor, camp })),
    [rounds, show, anchor, camp],
  );
  const upTo = useMemo(() => marksUpTo(marks, anchor, time), [marks, anchor, time]);
  const events = useMemo(
    () => (chosenAt === null ? NO_MARKS : eventsOf(upTo, chosenAt)),
    [upTo, chosenAt],
  );
  // Before its time, or on a side no longer shown, the event chosen is let go; it may come back.
  const event = events.find((mark) => mark.event === eventKey) ?? null;
  const eventId = event?.event ?? null;
  // The kill chosen is drawn whole, its killer and its victim, whichever side is shown.
  const eventMarks = useMemo(
    () =>
      eventId === null || show === "positions"
        ? NO_MARKS
        : marksOf(rounds, show, { anchor, camp: "both" }).filter((mark) => mark.event === eventId),
    [rounds, show, anchor, eventId],
  );
  const now = {
    rounds,
    anchor,
    camp,
    level,
    show,
    marks,
    chosen: focusAt ?? chosenAt,
    // Another round has the keyboard's focus: that one stands out.
    event: focusAt === null || focusAt === chosenAt ? eventMarks : NO_MARKS,
    unit: data?.scale ?? null,
  };
  const view = useRef(now);
  view.current = now;
  playRef.current = playing;

  if (!playing && toldTime !== time) setToldTime(time);

  /** Moves the slider's head, without a React render each frame. */
  const placeHead = useCallback(() => {
    const share = `${(timeRef.current / WINDOWS[view.current.anchor].length) * 100}%`;
    if (head.current) head.current.style.left = share;
    if (done.current) done.current.style.width = share;
  }, []);

  const seek = useCallback(
    (next: number) => {
      const { length } = WINDOWS[view.current.anchor];
      timeRef.current = Math.min(length, Math.max(0, next));
      setTime(timeRef.current);
      setToldTime(timeRef.current);
      placeHead();
      wake.current();
    },
    [placeHead],
  );

  const lineUp = useCallback(
    (next: Anchor) => {
      setAnchor(next);
      setPlaying(false);
      // Before the next render: the slider's head is placed at once, on the new window.
      view.current = { ...view.current, anchor: next };
      seek(opensAt(next, view.current.show));
    },
    [seek],
  );

  /** Chooses a round, or lets it go, with none of its kills or grenades. */
  const chooseRound = useCallback((key: string | null) => {
    setChosenKey(key);
    setEventKey(null);
  }, []);

  /** For what may go away with the focus in it: the focus then stays among the controls. */
  const keepFocus = useCallback(
    (node: HTMLElement | null) => () => {
      if (node?.contains(document.activeElement)) slider.current?.focus({ preventScroll: true });
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks for the rounds again
  useEffect(() => {
    const abort = new AbortController();
    setPlaying(false);
    setTime(timeRef.current);
    setAnswer(null);
    // The list goes away with the round that had the focus.
    setFocusKey(null);
    fetch(`${PUBLIC_API_PATH}${path}`, { signal: abort.signal })
      .then(readOverlay)
      .catch(() => "failed" as const)
      .then((next) => {
        if (abort.signal.aborted) return;
        if (typeof next !== "string" && next.rounds.length > 0) {
          // Where it opens: from the filters, and again only when they ask for another anchor.
          const before = openedFor.current;
          const planted = next.rounds.some((round) => round.plant);
          const wanted = before?.anchor === opens ? view.current.anchor : opens;
          const line = wanted === "plant" && !planted ? "start" : wanted;
          if (line !== view.current.anchor || before?.anchor !== opens) lineUp(line);
          if (before?.map !== next.map) levelPicked.current = false;
          if (before?.map !== next.map || (levelDue.current && !levelPicked.current)) {
            const { show, camp } = view.current;
            const moment = { anchor: line, time: timeRef.current, camp };
            setLevel(next.levels ? openingLevel(next.rounds, show, moment) : "upper");
          }
          levelDue.current = false;
          openedFor.current = { anchor: opens, map: next.map };
        }
        setAnswer({ path, found: next });
      });
    return () => abort.abort();
  }, [path, opens, attempt, lineUp]);

  // Without a round to draw, the radar leaves the page: it is made again when it comes back.
  const nothing = data !== null && rounds.length === 0;

  // The drawing, and the clock that moves it while playing. Paused, it draws only when what it
  // shows changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `nothing` takes the canvas' place away and gives it back
  useEffect(() => {
    if (!host.current || !probe.current) return;
    const box = host.current;
    let live = true;
    let frame = 0;
    let last: number | null = null;
    let told = 0;
    /** Whether the last drawing worked. Once one has failed, none is tried again at each frame. */
    let works: boolean | null = null;
    const draw = (again = false) => {
      if (!scene.current || (works === false && !again)) return;
      const { rounds, anchor, camp, level, show, marks, event, unit, chosen } = view.current;
      const time = timeRef.current;
      const positions = show === "positions";
      try {
        scene.current.draw({
          spots: positions ? spotsAt(rounds, { anchor, time, camp }, true) : [],
          marks: marksUpTo(marks, anchor, time),
          events: positions ? null : show,
          event,
          unit,
          level,
          chosen,
          rounds: rounds.length,
        });
        if (!works) setNoGraphics(false);
        works = true;
      } catch (error) {
        // The graphics gave up: said in words, and the page stays.
        if (works !== false) console.error(error);
        works = false;
        playRef.current = false;
        setPlaying(false);
        setTime(time);
        setNoGraphics(true);
      }
    };
    const step = (now: number) => {
      frame = 0;
      if (!live) return;
      if (playRef.current && last !== null) {
        const on = view.current.anchor;
        timeRef.current = playedTo(on, timeRef.current, now - last);
        placeHead();
        const over = timeRef.current >= WINDOWS[on].length;
        if (over) {
          playRef.current = false;
          setPlaying(false);
        }
        if (over || now - told > WORDS_EVERY) {
          told = now;
          setTime(timeRef.current);
        }
      }
      // Stopped: the next play starts its clock afresh.
      last = playRef.current ? now : null;
      draw();
      if (playRef.current) frame = requestAnimationFrame(step);
    };
    wake.current = () => {
      if (live && frame === 0) frame = requestAnimationFrame(step);
    };
    loadScene()
      .then(({ createOverlayScene }) =>
        probe.current && live
          ? createOverlayScene(box, shownMap, sizeOf(box), readColors(probe.current))
          : null,
      )
      .then((made) => {
        if (!made) return;
        if (!live) return made.destroy();
        scene.current = made;
        made.resize(sizeOf(box));
        // A canvas whose graphics context comes back (lost to the GPU) is drawn again. Its own: the
        // one before may still be in the page.
        made.canvas.addEventListener("webglcontextrestored", () => live && draw(true));
        draw();
      })
      .catch(() => live && setNoGraphics(true));
    const resize = new ResizeObserver(() => {
      scene.current?.resize(sizeOf(box));
      draw();
    });
    resize.observe(box);
    const unwatch = watchTheme(() => {
      if (probe.current) scene.current?.setColors(readColors(probe.current));
      draw();
    });
    // A hidden tab gets no frames: back in view, the playback goes on from where it was.
    const visibility = () => {
      last = null;
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      wake.current = () => {};
      resize.disconnect();
      unwatch();
      document.removeEventListener("visibilitychange", visibility);
      scene.current?.destroy();
      scene.current = null;
    };
  }, [shownMap, placeHead, nothing]);

  // What is drawn changed, or the playback started: a frame, which goes on as the loop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: they are what triggers it, read through `view` and `playRef`
  useEffect(() => {
    wake.current();
  }, [rounds, marks, eventMarks, anchor, camp, level, chosenAt, focusAt, playing]);

  /** Sets the time, the level and the choices for another view; once for each. */
  function turn(next: RadarShow) {
    const { anchor } = view.current;
    const turned = turnTo(memory.current, next, { anchor, time: timeRef.current });
    if (!turned) return;
    memory.current = turned.memory;
    setPlaying(false);
    setEventKey(null);
    clicked.current = null;
    seek(turned.time);
    if (!data) levelDue.current = true;
    else if (data.levels && !levelPicked.current) {
      setLevel(openingLevel(rounds, next, { anchor, time: turned.time, camp }));
    }
  }

  // The view changed with the address, not with a button: the way back, or a link.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another view asks for it
  useLayoutEffect(() => turn(show), [show]);

  /** Shows something else, and says so in the address. */
  function showNext(next: RadarShow) {
    if (next === show) return;
    // On the radar: the list may have been asked for just before.
    ask(
      { view: "radar", show: next === "positions" ? null : next },
      { meanwhile: () => setShow(next) },
    );
    turn(next);
  }

  /** Chooses the next kill or grenade of the round chosen, or the one before, on its level. */
  function goToEvent(by: 1 | -1) {
    const next = stepEvent(events, eventId, by);
    if (!next) return;
    setEventKey(next.event);
    setSteps(steps + 1);
    if (data?.levels) setLevel(next.low ? "lower" : "upper");
  }

  function toggle() {
    if (!data) return;
    if (!playing && timeRef.current >= length) seek(0);
    if (playing) setTime(timeRef.current);
    setPlaying(!playing);
  }

  function onKey(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Space keeps its own meaning on a button or a link.
    const control = (event.target as HTMLElement).closest("button, a");
    const step = event.shiftKey ? 5 : 1;
    if ((event.key === " " && !control) || event.key === "k") toggle();
    else if (event.key === "ArrowRight") seek(timeRef.current + step);
    else if (event.key === "ArrowLeft") seek(timeRef.current - step);
    else if (event.key === "Escape" && (chosenKey ?? focusKey) !== null) {
      chooseRound(null);
      setFocusKey(null);
    } else if (event.key === "Home" && event.target === slider.current) seek(0);
    else if (event.key === "End" && event.target === slider.current) seek(length);
    else return;
    event.preventDefault();
  }

  function onSlide(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    seek(((event.clientX - box.left) / box.width) * length);
  }

  /** The round of the dot under the pointer, or the kill or the grenade there with its round; again
   * at the same place, the next one there. */
  function onRadar(event: MouseEvent<HTMLDivElement>) {
    if (!data || noGraphics) return;
    const box = event.currentTarget.getBoundingClientRect();
    const size = [box.width, box.height] as const;
    const drawn = drawnAt(fitRadar(shownMap, ...size), size);
    /** The places as the canvas has them. */
    const inPicture = <P extends Place>(places: readonly P[]) =>
      leveled(places).map((place) => ({ ...place, x: drawn.x(place.x), y: drawn.y(place.y) }));
    const here = { x: event.clientX - box.left, y: event.clientY - box.top };
    const before = clicked.current;
    const again =
      before !== null &&
      Math.hypot(here.x - before.x, here.y - before.y) <= SAME_PLACE[pressedWith.current];
    // From the first of the clicks: a finger never lands twice on the same pixel, and another order
    // of the rounds around it would leave some out.
    const at = again ? before : here;
    clicked.current = at;
    const reach = REACH[pressedWith.current];
    const time = timeRef.current;
    if (show === "positions") {
      const spots = inPicture(spotsAt(rounds, { anchor, time, camp }));
      const picked = pick(
        nearest(spots, at, reach, (spot) => spot.round),
        chosenAt,
        again,
      );
      const round = picked === null ? undefined : rounds[picked];
      chooseRound(round ? roundKey(round) : null);
    } else {
      const shown = marksUpTo(marks, anchor, time);
      const picked = pick(
        nearest(inPicture(handlesOf(shown)), at, reach, (handle) => handle.event),
        eventId,
        again,
      );
      const round = rounds[shown.find((mark) => mark.event === picked)?.round ?? -1];
      setChosenKey(round ? roundKey(round) : null);
      setEventKey(picked);
    }
    // The keys that move the time work from here on.
    slider.current?.focus({ preventScroll: true });
  }

  const dayOf = useCallback(
    (round: OverlayRound) => shortDay(round.played_at, locale, timeZone),
    [locale, timeZone],
  );
  const many = (label: PluralLabel, count: number) => pluralLabel(label, count, locale);

  // Every round without a replay: nothing to draw, said in place of the radar.
  if (nothing) {
    return (
      <p className={cn(INSTEAD, "max-w-prose py-3 text-sm text-muted-foreground")}>
        {labels.noneDrawn}
      </p>
    );
  }

  const positions = show === "positions";
  const spots = positions ? spotsAt(rounds, { anchor, time, camp }) : [];
  const shown = leveled(spots);
  const shownMarks = leveled(upTo);
  /** What some marks are, counted in words. */
  const told = (some: readonly Mark[]) => {
    const count = (shape: Mark["shape"]) => some.filter((mark) => mark.shape === shape).length;
    if (show === "positions") return many(labels.players, some.length);
    return show === "kills"
      ? `${many(labels.counts.kill, count("kill"))}, ${many(labels.counts.death, count("death"))}`
      : many(labels.counts[show], count("landing"));
  };
  const inRounds = (some: readonly { round: number }[]) =>
    many(labels.rounds, new Set(some.map(({ round }) => round)).size);
  const standings = rounds.map((round) => standing(round, anchor, time).state);
  const underWay = standings.filter((state) => state === "live").length;
  const unplanted = standings.filter((state) => state === "noPlant").length;
  const planted = !data || rounds.some((round) => round.plant);
  // The grenades and the kills are those up to the instant: the whole round at the end.
  const ended = !positions && time >= length;
  const whenAt = (time: number) =>
    !positions && time >= length
      ? labels.whole[anchor]
      : fill(labels[positions ? "after" : "until"][anchor], { time: elapsedText(time) });
  const when = whenAt(time);
  // The same sentence, its time in large figures.
  const [before = "", after = ""] = labels[positions ? "after" : "until"][anchor].split("{time}");
  const early = marksBefore(marks);
  const reason = data && !positions ? emptyReason(anchor, marks, upTo, shownMarks) : null;
  const clock =
    anchor === "start"
      ? fill(labels.clock, { time: clockText(ROUND_SECONDS - time) })
      : fill(labels.bombClock, { time: clockText(BOMB_SECONDS - time) });
  const notes = data
    ? [
        data.total > data.limit &&
          fill(labels.capped, { limit: String(data.limit), total: String(data.total) }),
        data.unavailable > 0 && many(labels.unavailable, data.unavailable),
        !planted && labels.noPlants,
        unplanted > 0 && many(labels.withoutPlant, unplanted),
        early.length > 0 && fill(labels.beforePlant, { what: told(early) }),
      ].filter((note) => note !== false)
    : [];
  const share = `${(time / length) * 100}%`;

  return (
    // The parts of the page's own grid (`BOARD`): the keys of the playback work from any of them.
    <section aria-label={labels.radar} onKeyDown={onKey} className="contents">
      <span ref={probe} aria-hidden="true" className="hidden" />
      <div className={MAP}>
        {/* The list beside chooses a round without a pointer: the drawing is hidden from
            assistive technologies, which get the sentence under it. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: see above */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
        <div
          onPointerDown={(event) => {
            pressedWith.current = event.pointerType === "mouse" ? "mouse" : "touch";
          }}
          onClick={onRadar}
          className={cn(RADAR, data && !noGraphics && "cursor-pointer")}
          // The map asked for, known from the start: the box never changes, whatever is drawn in it.
          style={{ "--radar": radarRatio(map).toFixed(3) } as CSSProperties}
        >
          <div ref={host} aria-hidden="true" className="absolute inset-0" />
          {(noGraphics || !data) && (
            <div className="absolute inset-0 grid place-items-center p-6">
              {data ? (
                <Notice alert>{labels.noGraphics}</Notice>
              ) : found === null ? (
                <Notice>{many(labels.loading, expected)}</Notice>
              ) : (
                <Notice alert>
                  {found === "busy" ? labels.busy : labels.failed}
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2.5 pointer-coarse:h-11"
                    onClick={() => {
                      setAttempt(attempt + 1);
                      // The button goes away while it asks again: the focus stays here.
                      slider.current?.focus({ preventScroll: true });
                    }}
                  >
                    {labels.retry}
                  </Button>
                </Notice>
              )}
            </div>
          )}
          {reason && !noGraphics && show !== "positions" && (
            // Under the pointer's way: a click still reaches the radar.
            <div className="pointer-events-none absolute inset-x-0 top-0 grid place-items-center p-3">
              <Notice quiet={playing}>
                {fill(labels.empty[reason], {
                  none: labels.noneOf[show],
                  camp: labels.ofCamp[camp],
                })}
              </Notice>
            </div>
          )}
        </div>
      </div>

      <div className={BAND}>
        <div className="flex flex-wrap items-center gap-x-5">
          <Choices
            legend={labels.show}
            value={positions || show === "kills" ? show : "grenades"}
            onChange={(group) => showNext(group === "grenades" ? memory.current.kind : group)}
            options={GROUPS.map((value) => ({ value, label: labels.shows[value] }))}
          />
          {!positions && show !== "kills" && (
            <Choices
              legend={labels.kind}
              value={show}
              onChange={showNext}
              options={KINDS.map((value) => ({ value, label: labels.kinds[value] }))}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Button
            size="icon-sm"
            className="h-10 w-13 pointer-coarse:h-11"
            disabled={!data}
            aria-label={playing ? labels.pause : labels.play}
            title={playing ? labels.pause : labels.play}
            onClick={toggle}
          >
            {playing ? (
              <Pause aria-hidden="true" fill="currentColor" />
            ) : (
              <Play aria-hidden="true" fill="currentColor" />
            )}
          </Button>
          <div
            ref={slider}
            role="slider"
            tabIndex={0}
            aria-label={positions ? labels.timeline : labels.timelineUntil}
            aria-valuemin={0}
            aria-valuemax={length}
            aria-valuenow={Math.floor(toldTime)}
            aria-valuetext={whenAt(toldTime)}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              onSlide(event);
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) onSlide(event);
            }}
            className="relative h-10 min-w-32 flex-1 cursor-pointer touch-none outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:h-11"
          >
            <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 bg-highlight-soft" />
            <span
              ref={done}
              className="absolute top-1/2 left-0 h-1 -translate-y-1/2 bg-foreground"
              style={{ width: share }}
            />
            <span
              ref={head}
              className="absolute top-1/2 h-5 w-[3px] -translate-x-1/2 -translate-y-1/2 bg-foreground"
              style={{ left: share }}
            />
          </div>
          <p className="flex min-h-8 items-center gap-2.5 tabular-nums max-md:w-full">
            {ended ? (
              <span className="font-medium">{when}</span>
            ) : (
              <>
                {before && <span className="text-xs leading-tight font-medium">{before}</span>}
                <strong className="min-w-[2.2em] font-heading text-[1.75rem] leading-none font-bold tracking-tighter">
                  {elapsedText(time)}
                </strong>{" "}
                <span className="text-xs leading-tight">
                  <span className="block font-medium">{after}</span>{" "}
                  <span className="block text-muted-foreground">{clock}</span>
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-5">
          <Choices
            legend={labels.anchor}
            shown
            value={anchor}
            onChange={lineUp}
            options={ANCHORS.map((value) => ({
              value,
              label: labels.anchors[value],
              disabled: value === "plant" && !planted,
            }))}
          />
          <Choices
            legend={labels.camp}
            value={camp}
            onChange={setCamp}
            options={CAMPS.map((value) => ({ value, label: labels.camps[value] }))}
          />
          {/* There from the start for a map that has two. */}
          {(data ? data.levels : TWO_LEVELS.has(map)) && (
            <Choices
              legend={labels.level}
              shown
              value={level}
              onChange={(next) => {
                levelPicked.current = true;
                setLevel(next);
              }}
              options={LEVELS.map((value) => {
                const places: readonly Place[] = positions ? spots : upTo;
                const count = places.filter((place) => onLevel(place, value)).length;
                return {
                  value,
                  disabled: !data,
                  label: (
                    <>
                      {labels[value]}
                      <span
                        aria-hidden="true"
                        className="ml-1 min-w-[1.4em] text-left text-xs font-normal text-muted-foreground"
                      >
                        {data && count}
                      </span>
                      {data && (
                        <span className="sr-only">
                          ,{" "}
                          {positions
                            ? many(labels.levelCount, count)
                            : fill(labels.onLevel, { count: String(count) })}
                        </span>
                      )}
                    </>
                  ),
                };
              })}
            />
          )}
        </div>
        {/* On its own line, there before the rounds: nothing around it moves when they come. */}
        <p className="mt-1.5 min-h-4 text-xs font-medium tabular-nums">
          {data &&
            (positions
              ? fill(labels.underWay, {
                  count: String(underWay),
                  total: String(rounds.length - unplanted),
                })
              : fill(labels.countIn, { what: told(shownMarks), rounds: inRounds(shownMarks) }))}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {/* The form says the side, full or hollow whose it is: the colour only adds to it. */}
          <span className="inline-flex items-center gap-1.5">
            <Shape of="CT" />
            CT
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Shape of="T" />T
          </span>
          {camp !== "them" && <span>{labels.legend.us}</span>}
          {(camp !== "us" || eventMarks.some((mark) => !mark.ours)) && (
            <span>{labels.legend.them}</span>
          )}
          {positions ? (
            <span>{labels.legend.trail}</span>
          ) : (
            <Legend show={show} full={camp !== "them"} labels={labels} />
          )}
          <span className="hidden md:inline pointer-coarse:hidden">{labels.keys}</span>
        </p>
        {data && (
          <p className="sr-only">
            {positions
              ? fill(labels.summary, {
                  when,
                  players: many(labels.players, shown.length),
                  rounds: inRounds(shown),
                })
              : fill(labels.summaryUntil, {
                  period: when,
                  what: fill(labels.countIn, {
                    what: told(shownMarks),
                    rounds: inRounds(shownMarks),
                  }),
                })}
          </p>
        )}
        {(notes.length > 0 || sides) && (
          <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
            {sides && (
              <li>
                {labels.bothSides}{" "}
                {(["CT", "T"] as const).map((side) => (
                  <AddressLink
                    key={side}
                    href={sides[side]}
                    params={{ side }}
                    className="mr-2 font-semibold text-link underline underline-offset-3"
                  >
                    {side}
                  </AddressLink>
                ))}
              </li>
            )}
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </div>

      <div className={LIST}>
        <div className={LIST_BODY}>
          <ChosenRound
            slug={slug}
            round={chosen}
            at={chosen ? standing(chosen, anchor, time) : null}
            day={chosen ? dayOf(chosen) : ""}
            labels={labels}
            words={words}
            events={
              positions
                ? null
                : {
                    all: events,
                    chosen: event,
                    told: told(upTo.filter((mark) => mark.round === chosenAt)),
                    name: event && eventName(event, show, labels),
                    onStep: goToEvent,
                  }
            }
            steps={steps}
            playing={playing}
            keepFocus={keepFocus}
            onClear={() => {
              chooseRound(null);
              // The button goes away with the round: the focus stays among the controls.
              slider.current?.focus({ preventScroll: true });
            }}
          />
          {/* In its place from the start: the rounds take the place of the bars. */}
          {(data || found === null) && (
            <Panel
              title={labels.roundList}
              aside={<span className="max-md:hidden pointer-coarse:hidden">{labels.listKeys}</span>}
              flush
              className="flex min-h-0 flex-col"
              // Positioned: the rows' words for screen readers are, and would lengthen the page.
              bodyClassName={ROUNDS}
            >
              {data ? (
                <OverlayRounds
                  rounds={rounds}
                  chosen={chosenKey}
                  onChoose={chooseRound}
                  onFocus={setFocusKey}
                  dayOf={dayOf}
                  words={words}
                />
              ) : (
                <RowsWaiting
                  rows={Math.min(expected, 30)}
                  className="min-h-9 border-t px-2 first:border-t-0 pointer-coarse:min-h-11"
                />
              )}
            </Panel>
          )}
        </div>
      </div>
    </section>
  );
}

/** What is said over the radar while there is nothing to draw on it. */
function Notice({
  alert = false,
  quiet = false,
  children,
}: {
  alert?: boolean;
  /** Not told to screen readers: it comes and goes with the playback. */
  quiet?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role={alert ? "alert" : "status"}
      aria-live={quiet ? "off" : undefined}
      className="flex max-w-sm flex-col items-center bg-background px-3.5 py-2.5 text-center text-sm"
    >
      {children}
    </div>
  );
}

/** The marks of the drawing in the legend: the same forms, in the colour of the text. */
function FormMark({ form, size = 4 }: { form: Form; size?: number }) {
  const { side, full, cross } = form;
  const r = reachOf(side, size) - (full ? 0 : 0.75);
  const shape = full ? "fill-current" : "fill-none stroke-current";
  return (
    <svg
      aria-hidden="true"
      viewBox="-5.5 -5.5 11 11"
      strokeWidth="1.5"
      className="size-[0.6875rem]"
    >
      {side === "CT" ? (
        <circle r={r} className={shape} />
      ) : (
        <path d={`M0 ${-r}L${r} 0L0 ${r}L${-r} 0Z`} className={shape} />
      )}
      {cross && (
        <path
          d="M-2 -2L2 2M2 -2L-2 2"
          className={full ? "stroke-background forced-colors:stroke-[Canvas]" : "stroke-current"}
        />
      )}
    </svg>
  );
}

/** What the marks of the kills or the grenades mean: never the colour alone. Both sides' forms each
 * time, so that none is taken for the meaning. */
function Legend({ show, full, labels }: { show: Events; full: boolean; labels: OverlayLabels }) {
  const { legend } = labels;
  const item = (text: string, { cross = false, size }: { cross?: boolean; size?: number } = {}) => (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex items-center gap-0.5">
        <FormMark form={{ side: "CT", full, cross }} size={size} />
        <FormMark form={{ side: "T", full, cross }} size={size} />
      </span>
      {text}
    </span>
  );
  return show === "kills" ? (
    <>
      {item(legend.kill)}
      {item(legend.death, { cross: true })}
      <span>{legend.untilKilled}</span>
    </>
  ) : (
    <>
      {item(legend.thrown, { size: 2.5 })}
      {item(legend.lands)}
      {(show === "smoke" || show === "fire") && (
        <span className="inline-flex items-center gap-1.5">
          <svg aria-hidden="true" viewBox="-7 -7 14 14" className="size-3.5">
            <circle
              r="6.25"
              pathLength="42"
              strokeDasharray="4 3"
              strokeWidth="1.5"
              className="fill-none stroke-current"
            />
          </svg>
          {legend.area}
        </span>
      )}
      <span>{legend.untilThrown}</span>
    </>
  );
}

/** A kill or a grenade in words, and when: nobody is named. */
function eventName(
  mark: Mark,
  show: Events,
  labels: OverlayLabels,
): { what: string; when: string } {
  const when = fill(labels.after.start, { time: elapsedText(mark.t) });
  if (show === "kills") return { what: labels.stories[mark.story], when };
  return {
    what: fill(labels.stories[mark.story], { what: labels.one[show] }),
    when: fill(labels.thrownAt, { when }),
  };
}

/** The round chosen, and the link to its page at the instant shown. With kills or grenades
 * shown (`events`), those of the round one after the other, the link then opening a little before
 * the one chosen: what a click on the radar does, for the keyboard and screen readers too. */
function ChosenRound({
  slug,
  round,
  at,
  day,
  labels,
  words,
  events,
  steps,
  playing,
  keepFocus,
  onClear,
}: {
  slug: string;
  round: OverlayRound | null;
  at: ReturnType<typeof standing> | null;
  day: string;
  labels: OverlayLabels;
  words: RowWords;
  events: {
    all: readonly Mark[];
    chosen: Mark | null;
    /** What the round has to show, counted. */
    told: string;
    name: { what: string; when: string } | null;
    onStep: (by: 1 | -1) => void;
  } | null;
  steps: number;
  playing: boolean;
  /** A `ref` for what goes away with the round, or with its last kill or grenade. */
  keepFocus: (node: HTMLElement | null) => () => void;
  onClear: () => void;
}) {
  const event = events?.chosen ?? null;
  let tick: number | null = null;
  if (round && event) tick = leadTick(round, event.t);
  else if (round && !events && at?.state === "live") tick = tickAt(round, at.second);
  // The grenades and the kills of a round already over are still there.
  const gone = at && (events ? at.state === "noPlant" : at.state !== "live");
  const place =
    events && event
      ? fill(labels.place, {
          place: String(events.all.findIndex((one) => one.event === event.event) + 1),
          total: String(events.all.length),
        })
      : "";
  const count =
    events && events.all.length > 0
      ? fill(labels.inRound, { what: events.told })
      : labels.nothingInRound;
  const text =
    !round || !events || gone
      ? ""
      : events.name
        ? `${events.name.what}, ${events.name.when}, ${place}`
        : count;
  const [said, setSaid] = useState({ text, steps, reached: null as string | null });
  const next = tellRound(said, { text, event: event?.event ?? null, steps, playing });
  if (next !== said) setSaid(next);
  return (
    // Its place is kept, so that the rounds under it do not move when one is chosen.
    <Panel
      title={labels.chosen}
      className="shrink-0"
      bodyClassName={events ? "md:@3xl:min-h-52" : "md:@3xl:min-h-36"}
    >
      <p role="status" className="sr-only">
        {said.text}
      </p>
      {!round || !at ? (
        <p className="text-sm text-muted-foreground">{events ? labels.noneEvent : labels.none}</p>
      ) : (
        <div ref={keepFocus} className="flex flex-col gap-2.5">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 text-sm tabular-nums">
              <span className="flex items-center gap-2 text-base leading-tight font-semibold">
                <ResultMark result={round.won ? "win" : "loss"} />
                {words.round} {round.round}
                <span className="text-xs font-normal text-muted-foreground">{day}</span>
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {fill(labels.facts, {
                  score: `${round.score_us}–${round.score_them}`,
                  side: round.side,
                  result: words[round.won ? "won" : "lost"].name.toLowerCase(),
                })}
              </span>
              {gone && (
                <span className="mt-1 block text-xs">
                  {at.state === "over" ? labels.over : labels.noPlant}
                </span>
              )}
            </p>
            <Button
              variant="ghost"
              size="icon-sm"
              className="-mt-1.5 max-md:size-9 pointer-coarse:size-11"
              aria-label={labels.clear}
              title={labels.clear}
              onClick={onClear}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
          {events && !gone && (
            <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2">
              <p className="min-w-0 text-sm tabular-nums">
                {events.name ? (
                  <>
                    <span className="font-medium">{events.name.what}</span>
                    <span className="block text-xs text-muted-foreground">
                      {events.name.when} · {place}
                    </span>
                  </>
                ) : (
                  count
                )}
              </p>
              {events.all.length > 0 && (
                <span ref={keepFocus} className="flex shrink-0 gap-1">
                  {([-1, 1] as const).map((by) => (
                    <Button
                      key={by}
                      variant="outline"
                      size="icon-sm"
                      className="max-md:size-9 pointer-coarse:size-11"
                      aria-label={by < 0 ? labels.previous : labels.next}
                      title={by < 0 ? labels.previous : labels.next}
                      onClick={() => events.onStep(by)}
                    >
                      {by < 0 ? (
                        <ChevronLeft aria-hidden="true" />
                      ) : (
                        <ChevronRight aria-hidden="true" />
                      )}
                    </Button>
                  ))}
                </span>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Link
              href={roundHref(round.match_id, round.round, { team: slug, at: tick })}
              prefetch={false}
              className={cn(buttonVariants({ variant: "outline" }), "pointer-coarse:h-11")}
            >
              {tick === null ? labels.openRound : labels.openMoment}
              <ArrowRight aria-hidden="true" />
            </Link>
            {event && <span className="text-xs text-muted-foreground">{labels.opensBefore}</span>}
          </div>
        </div>
      )}
    </Panel>
  );
}
