// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ArrowRight, Pause, Play, X } from "lucide-react";
import Link from "next/link";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { preload } from "react-dom";
import { readColors, watchTheme } from "@/components/replay/colors";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { type PluralLabel, pluralLabel, shortDay } from "@/lib/format";
import { roundHref } from "@/lib/match";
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
  busiestLevel,
  type Camp,
  elapsedText,
  type OverlayRound,
  onLevel,
  pickRound,
  playedTo,
  readOverlay,
  roundsNear,
  spotsAt,
  standing,
  type TeamRoundOverlay,
  tickAt,
  WINDOWS,
} from "@/lib/team-overlay";
import { roundKey } from "@/lib/team-rounds";
import { OverlayRounds, type RowWords } from "./overlay-rounds";
import type { OverlayScene } from "./overlay-scene";

/** The `teamOverlay` messages, as written: this component fills in their numbers. */
export type OverlayLabels = typeof import("../../../messages/en.json")["teamOverlay"];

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

/** One choice among a few, the current one pressed. */
function Choices<T extends string>({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="m-0 inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
      <legend className="sr-only">{legend}</legend>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className="h-8 rounded-sm px-2.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums hover:text-foreground disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-highlight-soft aria-pressed:font-semibold aria-pressed:text-foreground md:h-6"
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * A team's filtered rounds of one map, all at the same instant on its radar: a dot per player
 * alive, with the last seconds of their way. Lined up on the start of the rounds or on the plant
 * (`opens`), a slider moves them together. A click on a dot, or the list beside, chooses a round,
 * which stands out; its link opens it in the 2D viewer at this instant. Nobody is named.
 */
export function RoundOverlay({
  slug,
  map,
  path,
  expected,
  opens,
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
  /** The same page on one of our sides, when the filters keep both. */
  sides: { CT: string; T: string } | null;
  labels: OverlayLabels;
  words: RowWords;
  locale: Locale;
  timeZone: string;
}) {
  const [answer, setAnswer] = useState<{
    path: string;
    found: TeamRoundOverlay | "busy" | "failed";
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [noGraphics, setNoGraphics] = useState(false);
  const [anchor, setAnchor] = useState<Anchor>(opens);
  const [time, setTime] = useState(WINDOWS[opens].opens);
  const [playing, setPlaying] = useState(false);
  const [camp, setCamp] = useState<Camp>("us");
  const [level, setLevel] = useState<Level>("upper");
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  /** The round with the keyboard's focus in the list: it stands out before it is chosen. */
  const [focusKey, setFocusKey] = useState<string | null>(null);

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
  /** Asks for a frame: a redraw when paused, the loop's start when playing. */
  const wake = useRef<() => void>(() => {});

  // Rounds asked for with other filters are not these ones.
  const found = answer?.path === path ? answer.found : null;
  const data = found !== null && typeof found !== "string" ? found : null;
  const rounds: readonly OverlayRound[] = useMemo(() => data?.rounds ?? [], [data]);
  // The answer's own map: the positions are in its pixels.
  const shownMap = data?.map ?? map;
  const { length } = WINDOWS[anchor];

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
  const view = useRef({ rounds, anchor, camp, level, chosen: focusAt ?? chosenAt });
  view.current = { rounds, anchor, camp, level, chosen: focusAt ?? chosenAt };
  playRef.current = playing;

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
      seek(WINDOWS[next].opens);
    },
    [seek],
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
          if (before?.map !== next.map) {
            const now = { anchor: line, time: timeRef.current, camp: view.current.camp };
            setLevel(next.levels ? busiestLevel(spotsAt(next.rounds, now)) : "upper");
          }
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
    const draw = () => {
      if (!scene.current) return;
      const { rounds, anchor, camp, level, chosen } = view.current;
      const spots = spotsAt(rounds, { anchor, time: timeRef.current, camp }, true);
      scene.current.draw({ spots, level, chosen, rounds: rounds.length });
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
          ? createOverlayScene(box, shownMap, box.clientWidth || 600, readColors(probe.current))
          : null,
      )
      .then((made) => {
        if (!made) return;
        if (!live) return made.destroy();
        scene.current = made;
        made.resize(box.clientWidth);
        // A canvas whose graphics context comes back (lost to the GPU) is drawn again.
        box.querySelector("canvas")?.addEventListener("webglcontextrestored", draw);
        draw();
      })
      .catch(() => live && setNoGraphics(true));
    const resize = new ResizeObserver(() => {
      scene.current?.resize(box.clientWidth);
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
  }, [rounds, anchor, camp, level, chosenAt, focusAt, playing]);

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
      setChosenKey(null);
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

  /** The round of the dot under the pointer; again at the same place, the next one there. */
  function onRadar(event: MouseEvent<HTMLDivElement>) {
    if (!data || noGraphics) return;
    const box = event.currentTarget.getBoundingClientRect();
    const unit = 1024 / box.width;
    const here = { x: event.clientX - box.left, y: event.clientY - box.top };
    const before = clicked.current;
    const again =
      before !== null &&
      Math.hypot(here.x - before.x, here.y - before.y) <= SAME_PLACE[pressedWith.current];
    // From the first of the clicks: a finger never lands twice on the same pixel, and another order
    // of the rounds around it would leave some out.
    const at = again ? before : here;
    clicked.current = at;
    const spots = spotsAt(rounds, { anchor, time: timeRef.current, camp });
    const near = roundsNear(
      data.levels ? spots.filter((spot) => onLevel(spot, level)) : spots,
      { x: at.x * unit, y: at.y * unit },
      REACH[pressedWith.current] * unit,
    );
    const picked = pickRound(near, chosenAt, again);
    const round = picked === null ? undefined : rounds[picked];
    setChosenKey(round ? roundKey(round) : null);
    // The keys that move the time work from here on.
    slider.current?.focus({ preventScroll: true });
  }

  const dayOf = useCallback(
    (round: OverlayRound) => shortDay(round.played_at, locale, timeZone),
    [locale, timeZone],
  );
  const many = (label: PluralLabel, count: number) => pluralLabel(label, count, locale);

  // Every round without a 2D view: nothing to draw, said in place of the radar.
  if (nothing) {
    return (
      <p className="max-w-prose rounded-lg border border-dashed border-border px-3.5 py-3 text-sm text-muted-foreground">
        {labels.noneDrawn}
      </p>
    );
  }

  const spots = spotsAt(rounds, { anchor, time, camp });
  const shown = data?.levels ? spots.filter((spot) => onLevel(spot, level)) : spots;
  const standings = rounds.map((round) => standing(round, anchor, time).state);
  const underWay = standings.filter((state) => state === "live").length;
  const unplanted = standings.filter((state) => state === "noPlant").length;
  const planted = !data || rounds.some((round) => round.plant);
  const when = fill(labels.after[anchor], { time: elapsedText(time) });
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
      ].filter((note) => note !== false)
    : [];
  const share = `${(time / length) * 100}%`;

  return (
    // As the 2D viewer: on a computer the radar is as tall as leaves its controls in view under it,
    // and the rounds stand beside, as tall as it.
    <section
      aria-label={labels.radar}
      onKeyDown={onKey}
      className="flex flex-col gap-3.5 [--map:clamp(20rem,calc(100dvh-15rem),44rem)] lg:grid lg:[--map:clamp(20rem,min(calc(100dvh-15rem),calc(100cqw-23rem)),44rem)] lg:grid-cols-[minmax(0,var(--map))_minmax(0,1fr)]"
    >
      <span ref={probe} aria-hidden="true" className="hidden" />
      <Panel
        title={labels.radar}
        aside={
          <span className="flex flex-wrap items-center gap-2">
            <Choices
              legend={labels.camp}
              value={camp}
              onChange={setCamp}
              options={CAMPS.map((value) => ({ value, label: labels.camps[value] }))}
            />
            {data?.levels && (
              <Choices
                legend={labels.level}
                value={level}
                onChange={setLevel}
                options={LEVELS.map((value) => {
                  const count = spots.filter((spot) => onLevel(spot, value)).length;
                  return {
                    value,
                    label: (
                      <>
                        {labels[value]} <span aria-hidden="true">{count}</span>
                        <span className="sr-only">, {many(labels.levelCount, count)}</span>
                      </>
                    ),
                  };
                })}
              />
            )}
          </span>
        }
        flush
      >
        <div className="bg-muted">
          {/* The list beside chooses a round without a pointer: the drawing is hidden from
              assistive technologies, which get the sentence under it. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: see above */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
          <div
            onPointerDown={(event) => {
              pressedWith.current = event.pointerType === "mouse" ? "mouse" : "touch";
            }}
            onClick={onRadar}
            className={cn(
              "relative mx-auto aspect-square w-full md:max-lg:max-w-(--map)",
              data && !noGraphics && "cursor-pointer",
            )}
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
                      className="mt-2.5"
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
          </div>
        </div>
        <div className="flex flex-col gap-1 border-t border-border px-3.5 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <span aria-hidden="true">{labels.anchor}</span>
              <Choices
                legend={labels.anchor}
                value={anchor}
                onChange={lineUp}
                options={ANCHORS.map((value) => ({
                  value,
                  label: labels.anchors[value],
                  disabled: value === "plant" && !planted,
                }))}
              />
            </span>
            <p className="text-sm tabular-nums">
              <span className="font-semibold">{when}</span>{" "}
              <span className="text-xs text-muted-foreground">({clock})</span>
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="icon-sm"
              className="max-md:size-9"
              disabled={!data}
              aria-label={playing ? labels.pause : labels.play}
              title={playing ? labels.pause : labels.play}
              onClick={toggle}
            >
              {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
            </Button>
            <div
              ref={slider}
              role="slider"
              tabIndex={0}
              aria-label={labels.timeline}
              aria-valuemin={0}
              aria-valuemax={length}
              aria-valuenow={Math.floor(time)}
              aria-valuetext={when}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                onSlide(event);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) onSlide(event);
              }}
              className="relative h-9 flex-1 cursor-pointer touch-none rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="absolute inset-x-0 top-4 h-1 rounded-full bg-muted" />
              <span
                ref={done}
                className="absolute top-4 left-0 h-1 rounded-full bg-foreground/55"
                style={{ width: share }}
              />
              <span
                ref={head}
                className="absolute top-[11px] h-3.5 w-1 -translate-x-1/2 rounded-full bg-foreground"
                style={{ left: share }}
              />
            </div>
          </div>
          <p className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
            {data && (
              <span className="font-medium text-foreground tabular-nums">
                {fill(labels.underWay, {
                  count: String(underWay),
                  total: String(rounds.length - unplanted),
                })}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <i aria-hidden="true" className="size-2 rounded-full bg-side-ct" />
              CT
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i aria-hidden="true" className="size-2 rounded-full bg-side-t" />T
            </span>
            {camp !== "them" && <span>{labels.legend.us}</span>}
            {camp !== "us" && <span>{labels.legend.them}</span>}
            <span>{labels.legend.trail}</span>
            <span className="hidden md:inline">{labels.keys}</span>
          </p>
          {data && (
            <p className="sr-only">
              {fill(labels.summary, {
                when,
                players: many(labels.players, shown.length),
                rounds: many(labels.rounds, new Set(shown.map((spot) => spot.round)).size),
              })}
            </p>
          )}
          {(notes.length > 0 || sides) && (
            <ul className="flex flex-col gap-1 text-xs tabular-nums">
              {sides && (
                <li>
                  {labels.bothSides}{" "}
                  {(["CT", "T"] as const).map((side) => (
                    <Link
                      key={side}
                      href={sides[side]}
                      scroll={false}
                      className="mr-2 font-semibold text-link underline underline-offset-3"
                    >
                      {side}
                    </Link>
                  ))}
                </li>
              )}
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
      <div className="relative min-w-0">
        <div className="flex flex-col gap-3.5 lg:absolute lg:inset-0">
          <ChosenRound
            slug={slug}
            round={chosen}
            at={chosen ? standing(chosen, anchor, time) : null}
            day={chosen ? dayOf(chosen) : ""}
            labels={labels}
            words={words}
            onClear={() => {
              setChosenKey(null);
              // The button goes away with the round: the focus stays among the controls.
              slider.current?.focus({ preventScroll: true });
            }}
          />
          {data && (
            <Panel
              title={labels.roundList}
              aside={<span className="hidden md:inline">{labels.listKeys}</span>}
              flush
              className="flex min-h-0 flex-col"
              // Positioned: the rows' words for screen readers are, and would lengthen the page.
              bodyClassName="relative min-h-0 overflow-y-auto max-lg:max-h-96"
            >
              <OverlayRounds
                rounds={rounds}
                chosen={chosenKey}
                onChoose={setChosenKey}
                onFocus={setFocusKey}
                dayOf={dayOf}
                words={words}
              />
            </Panel>
          )}
        </div>
      </div>
    </section>
  );
}

/** What is said over the radar while there is nothing to draw on it. */
function Notice({ alert = false, children }: { alert?: boolean; children: ReactNode }) {
  return (
    <div
      role={alert ? "alert" : "status"}
      className="flex max-w-sm flex-col items-center rounded-md border border-border bg-card px-3.5 py-2.5 text-center text-sm"
    >
      {children}
    </div>
  );
}

/** The round chosen, and its link to the 2D viewer at the instant shown. */
function ChosenRound({
  slug,
  round,
  at,
  day,
  labels,
  words,
  onClear,
}: {
  slug: string;
  round: OverlayRound | null;
  at: ReturnType<typeof standing> | null;
  day: string;
  labels: OverlayLabels;
  words: RowWords;
  onClear: () => void;
}) {
  const tick = round && at?.state === "live" ? tickAt(round, at.second) : null;
  return (
    <Panel title={labels.chosen} className="shrink-0">
      {!round || !at ? (
        <p className="text-sm text-muted-foreground">{labels.none}</p>
      ) : (
        <div className="flex flex-col gap-2.5">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 text-sm tabular-nums">
              <span className="font-semibold">
                R{round.round} · {day}
              </span>
              <span className="block text-xs text-muted-foreground">
                {fill(labels.facts, {
                  score: `${round.score_us}–${round.score_them}`,
                  side: round.side,
                  result: words[round.won ? "won" : "lost"].name.toLowerCase(),
                })}
              </span>
              {at.state !== "live" && (
                <span className="mt-1 block text-xs">
                  {at.state === "over" ? labels.over : labels.noPlant}
                </span>
              )}
            </p>
            <Button
              variant="ghost"
              size="icon-sm"
              className="max-md:size-9"
              aria-label={labels.clear}
              title={labels.clear}
              onClick={onClear}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
          <Link
            href={roundHref(round.match_id, round.round, { team: slug, at: tick })}
            prefetch={false}
            className={cn(buttonVariants(), "self-start")}
          >
            {tick === null ? labels.openRound : labels.openMoment}
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      )}
    </Panel>
  );
}
