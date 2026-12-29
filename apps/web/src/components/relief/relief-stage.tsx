// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// Where the model stands in a page: a still picture of the bare map first (without JavaScript, and
// until the engine is there), then the round on the model, still on its moment, in the same frame.
// Without WebGL2, on a map we have not drawn, or when the graphics card gives up, the same round is
// drawn flat. The stage has no button: the page's own go through the controller.
//
// The still shows the whole map, never the moment's own shot, so nothing of the round can be drawn
// on it. With `sketched`, the round comes before the engine all the same: in SVG, from the model's
// outlines, as the engine's camera will see it. The model then takes its place, mark for mark.
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { watchTheme } from "@/components/replay/colors";
import type { Theme } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { lazyModule } from "@/lib/lazy";
import { boundsOf } from "@/lib/radar-fit";
import type { ReliefController, ReliefState } from "@/lib/relief/controller";
import { collide, follow, type Label, settle } from "@/lib/relief/labels";
import { type ModelData, modelSrc, modelStoreys } from "@/lib/relief/model";
import { type Palette, paletteOf, parseColour, type Rgb, stageVars } from "@/lib/relief/palette";
import type { ReliefRound } from "@/lib/relief/round";
import { type Box, castOf, FRAMING, type Framing, shotsOf, WHOLE } from "@/lib/relief/shots";
import type { Anchors } from "@/lib/relief/stand";
import type { Side } from "@/lib/replay";
import type { Models } from "./engine";
import type { FlatSurface } from "./flat-surface";
import { ReliefStill } from "./relief-still";
import type { Surface } from "./surface";
import type { ReliefProblem } from "./use-relief";

/** What the stage writes, in the reader's language. */
export interface ReliefWords {
  /** What the picture shows, for who does not see it: the answer, in a sentence. */
  label: string;
  /** The name on the piece of the player of the page ("You", or their name). */
  you: string;
  /** The distance on the line: `{metres}` is replaced by a whole number. */
  metres: string;
  /** Beside the name of a player on the storey that is not shown. */
  otherStorey: string;
  loading: string;
  missing: string;
  failed: string;
  retry: string;
  /** The model cannot be shown here: the round is drawn flat. */
  flat: string;
  /** It could be, but did not come (the network, a new release): drawn flat too. */
  unloaded: string;
  /** We have not drawn this map. */
  unknownMap: string;
  /** The replay stops before the round does. */
  truncated: string;
}

/** How long the camera takes from a view to the next, in ms. */
const TRAVEL = 900;
/** How often the names choose their side again while the round moves, in ms. */
const SETTLE_EVERY = 120;
/** How long the name of the fallen stays, in seconds. */
const NAMED = 2;
/** Loading is said only if it lasts, in ms. */
const PATIENCE = 900;

const engine = lazyModule(() => import("./engine"));
const drawing = lazyModule(() => import("./flat-surface"));

/** The last maps opened: from a proof to the next, the model is there already. */
const models = new Map<string, Promise<Models>>();
const KEPT = 2;

function loadModels(map: string): Promise<Models> {
  const known = models.get(map);
  if (known) return known;
  const fetched = Promise.all(
    modelStoreys(map).map(async (storey) => {
      // As a round's page preloads it (`FETCHED`): any option here would ask again.
      const answer = await fetch(modelSrc(map, storey));
      if (!answer.ok) throw new Error(`relief: no model of ${map} (${answer.status})`);
      return [storey, (await answer.json()) as ModelData] as const;
    }),
  ).then((list): Models => Object.fromEntries(list));
  // A failure is forgotten: the next stage tries again.
  fetched.catch(() => models.delete(map));
  models.set(map, fetched);
  for (const old of models.keys()) if (models.size > KEPT && old !== map) models.delete(old);
  return fetched;
}

/** The model did not come: nothing is said of what the browser can do. */
class Unloaded extends Error {}

/** The share of the picture its legend covers, where that is a lot of it (a phone); 0 elsewhere. */
function footOf(picture: HTMLElement | null, legend: HTMLElement | null): number {
  if (!picture || !legend) return 0;
  const { bottom, height } = picture.getBoundingClientRect();
  const share = height && (bottom - legend.getBoundingClientRect().top) / height;
  return share > 0.1 && share < 0.4 ? share : 0;
}

const isCalm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The palette on an element, as the browser resolves it (the tokens are `light-dark()` pairs). */
function readPalette(probe: HTMLElement, map: string): Palette {
  const read = (name: string): Rgb | null => {
    probe.style.color = `var(${name})`;
    return parseColour(getComputedStyle(probe).color);
  };
  const scheme = getComputedStyle(probe).colorScheme;
  const dark = scheme.includes("light")
    ? scheme.includes("dark") && matchMedia("(prefers-color-scheme: dark)").matches
    : scheme.includes("dark");
  return paletteOf(map, dark ? "dark" : "light", read);
}

/** A side as a form: a disc for a counter-terrorist, a square on its corner for a terrorist; a plain
 * square for the bomb. */
export function SideMark({ side, className }: { side: Side | "bomb" | null; className?: string }) {
  return (
    <svg viewBox="0 0 10 10" aria-hidden="true" className={cn("inline size-2.5", className)}>
      {side === "CT" ? (
        <circle cx="5" cy="5" r="4" fill="currentColor" />
      ) : side === "bomb" ? (
        <path d="M1 1h8v8H1z" fill="currentColor" />
      ) : (
        <path d="M5 0 10 5 5 10 0 5z" fill="currentColor" />
      )}
    </svg>
  );
}

export function ReliefStage({
  map,
  controller,
  problem = null,
  onRetry,
  theme,
  words,
  framing: asked = FRAMING,
  legend,
  studied = false,
  named,
  flat: plain = false,
  notes = true,
  onKind,
  faded = false,
  lazy = false,
  sketched = false,
  className,
}: {
  /** The match's map, known before its replay: its picture and its model are fetched at once. */
  map: string | null;
  controller: ReliefController | null;
  /** Why there is no controller, when there will be none. */
  problem?: ReliefProblem | null;
  onRetry?: () => void;
  theme: Theme;
  words: ReliefWords;
  framing?: Framing;
  /** Whose form each is, written in a corner of the picture: the two sides, in order, and the bomb. */
  legend?: readonly { side: Side | "bomb"; text: string }[] | undefined;
  /** The picture stays beside a round that is read at length: the distance, large on arrival, is
   * written smaller once the round is played, or another action chosen. */
  studied?: boolean;
  /** How many names are written, the most important first; everyone's by default. */
  named?: number;
  /** Draws the round flat even where the model could be shown. */
  flat?: boolean;
  /** Says over the picture what is particular about it (drawn flat, a replay that stops early). A
   * page that keeps its picture free of text says it elsewhere, from `onKind`. */
  notes?: boolean;
  /** What the round is drawn on, each time it changes; null while there is nothing, or a sketch
   * waiting for the model. `unloaded`: flat, because the model did not come. */
  onKind?: (kind: "model" | "flat" | null, unloaded: boolean) => void;
  /** Melts the picture's edges into the ground: for a page that has the same one. */
  faded?: boolean;
  /** The picture is under the fold. */
  lazy?: boolean;
  /** Draws the round as the model will stand, until the engine is there. */
  sketched?: boolean;
  /** Its size: by default, a ratio of its own. */
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const tags = useRef<HTMLDivElement>(null);
  const [surface, setSurface] = useState<Surface | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);
  const [unloaded, setUnloaded] = useState(false);
  /** Neither the model nor the flat drawing came: there is nothing to draw the round on. */
  const [broken, setBroken] = useState(false);
  const tried = useRef(false);
  const round = controller?.round ?? null;
  // By its values: a page may write it in place.
  const { scale, line, steady = false } = asked;
  const [right, up] = asked.shift;
  const framing = useMemo<Framing>(
    () => ({ shift: [right, up], scale, line, steady }),
    [right, up, scale, line, steady],
  );
  /** The legend, over the foot of the picture. */
  const key = useRef<HTMLParagraphElement>(null);
  const framed = useCallback(
    (): Framing => ({ ...framing, foot: footOf(host.current, key.current) }),
    [framing],
  );
  /** What the surface is made for: the same one serves every round of a map, and waits for the next
   * replay between two of them. */
  const kept = useRef<{ map: string; onModel: boolean } | null>(null);
  if (round) {
    const { map: name, mapped } = round;
    kept.current = { map: name, onModel: mapped && modelStoreys(name).length > 0 };
  } else if (kept.current?.map !== map) kept.current = null;
  const played = kept.current?.map ?? null;
  const onModel = kept.current?.onModel ?? false;
  const shown = surface !== null && controller !== null;
  const opening = useRef(controller);
  if (controller) opening.current = controller;

  const kind = shown && surface.kind !== "sketch" ? surface.kind : null;
  useEffect(() => onKind?.(kind, unloaded), [kind, unloaded, onKind]);

  // The engine and the model do not need the replay to come.
  useEffect(() => {
    if (plain || !map || modelStoreys(map).length === 0) return;
    engine.load().catch(() => {});
    if (sketched) drawing.load().catch(() => {});
    loadModels(map).catch(() => {});
  }, [map, plain, sketched]);

  useEffect(() => {
    setSlow(false);
    if (shown || problem) return;
    const timer = setTimeout(() => setSlow(true), PATIENCE);
    return () => clearTimeout(timer);
  }, [shown, problem]);

  // What the round is drawn on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is what makes it again
  useEffect(() => {
    const box = host.current;
    const first = opening.current;
    if (!box || !played || !first) return;
    let live = true;
    let made: Surface | null = null;
    /** What was drawn before the model, under it until it has gone. */
    let before: FlatSurface | null = null;
    let canvas: HTMLCanvasElement | null = null;
    /** Gives the canvas's context back, whoever holds it. */
    let release = () => {};
    let gone = () => false;
    let fallen = false;
    setUnloaded(false);
    setBroken(false);
    const pose = (frame = WHOLE) => {
      const { view, moment } = first.getState();
      const shots = shotsOf(first.round, frame, framed());
      return shots.of(view ?? "moment", moment, first.tick(), true);
    };
    const flat = async () => {
      const { FlatSurface } = await drawing.load();
      if (!live) return;
      // Our radars rarely fill their frame: the picture is of the map itself. Without a radar, the
      // round has a frame of its own, all of it used.
      const [left, top, right, bottom] = boundsOf(first.round.mapped ? played : null);
      const frame: Box = [left, top, right, bottom];
      made = new FlatSurface(box, pose(frame), null, frame);
      setSurface(made);
    };
    const layFlat = () => {
      flat().catch(() => {
        if (live) setBroken(true);
      });
    };
    const sketch = async () => {
      const [{ FlatSurface }, data] = await Promise.all([drawing.load(), loadModels(played)]);
      if (!live || made || fallen || !data.upper) return;
      before = new FlatSurface(box, pose(data.upper.box), data);
      made = before;
      setSurface(made);
    };
    /** From the model to the flat drawing, once. */
    const fall = () => {
      if (fallen) return;
      fallen = true;
      made?.destroy();
      made = null;
      canvas?.remove();
      setSurface(null);
      layFlat();
    };
    // The graphics card gave up: the round goes on flat, and the browser is told that the context
    // is waited for. When it comes back, on the canvas kept aside, the model is made again.
    const lost = (event: Event) => {
      event.preventDefault();
      fall();
    };
    const restored = () => setAttempt((n) => n + 1);
    const model = async () => {
      const [{ Relief }, data] = await Promise.all([engine.load(), loadModels(played)]).catch(
        () => {
          throw new Unloaded();
        },
      );
      if (!live) return;
      canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.className = "absolute inset-0 size-full";
      box.append(canvas);
      const gl = Relief.context(canvas);
      release = () => Relief.release(gl);
      gone = () => gl?.isContextLost() ?? false;
      canvas.addEventListener("webglcontextlost", lost);
      canvas.addEventListener("webglcontextrestored", restored);
      const palette = probe.current && readPalette(probe.current, played);
      const frame = data.upper?.box;
      if (!gl || !palette || !frame) throw new Error("relief: no WebGL2");
      const at = { palette, storey: first.getState().storey, pose: pose(frame) };
      const relief = await Relief.create(canvas, gl, data, at, () => !live);
      if (!live) return;
      if (!relief) throw new Error("relief: context lost");
      made = relief;
      if (before && opening.current) {
        // Over the same marks: the first frame seen has its own, from where the page is by now.
        const { round, tick, getState } = opening.current;
        const { view, moment, storey, playing } = getState();
        const shots = shotsOf(round, relief.box, framed());
        relief.show(round);
        relief.setStorey(storey);
        relief.setWide(view === "map" || view === "flat");
        relief.seek(tick());
        relief.go(() => shots.of(view ?? "moment", moment, tick(), true), 0);
        const calm = isCalm() || playing;
        if (!calm) canvas.animate([{ opacity: 0 }, { opacity: 1 }], 300);
        before.leave(calm);
      }
      setSurface(relief);
    };
    const start = () => {
      if (!live) return;
      if (!onModel || plain) return layFlat();
      model().catch((error: unknown) => {
        if (!live) return;
        setUnloaded(error instanceof Unloaded);
        if (!gone()) {
          // The model cannot be made here: nothing to wait for, and the card is given back.
          canvas?.removeEventListener("webglcontextlost", lost);
          canvas?.removeEventListener("webglcontextrestored", restored);
          release();
        }
        fall();
      });
    };
    if (sketched && onModel && !plain && typeof WebGL2RenderingContext === "function") {
      sketch().catch(() => {});
    }
    // After the first paint, when the page has nothing better to do.
    const idle = window.requestIdleCallback?.(start, { timeout: 600 });
    const timer = idle === undefined ? setTimeout(start, 60) : undefined;
    return () => {
      live = false;
      if (idle !== undefined) cancelIdleCallback(idle);
      clearTimeout(timer);
      canvas?.removeEventListener("webglcontextlost", lost);
      canvas?.removeEventListener("webglcontextrestored", restored);
      made?.destroy();
      before?.destroy();
      // The model gave it back already, unless it was lost since, and came back.
      release();
      canvas?.remove();
      setSurface(null);
    };
  }, [played, onModel, plain, framed, sketched, attempt]);

  // The round on it, and what the controller says.
  useEffect(() => {
    const box = host.current;
    if (!surface || !controller || !tags.current || !box) return;
    const { round } = controller;
    const calm = isCalm();
    let framing = framed();
    let shots = shotsOf(round, surface.box, framing);
    surface.show(round);
    surface.seek(controller.tick());
    let was: ReliefState | null = null;
    const sync = () => {
      const now = controller.getState();
      surface.setStorey(now.storey);
      if (!was || now.view !== was.view || now.moment !== was.moment) {
        const { view, moment } = now;
        surface.setWide(view === "map" || view === "flat");
        surface.go(
          () => shots.of(view ?? "moment", moment, controller.tick(), calm),
          was && !calm ? TRAVEL : 0,
        );
      }
      was = now;
    };
    sync();
    // A smaller window, or longer words on a phone: the legend then covers what it did not.
    const size = new ResizeObserver(() => {
      const now = framed();
      if (Math.abs((now.foot ?? 0) - (framing.foot ?? 0)) < 0.02) return;
      framing = now;
      // Its way goes on: the camera asks for its shot at every frame.
      shots = shotsOf(round, surface.box, framing);
      surface.seek(controller.tick());
    });
    size.observe(box);
    const names = labelling(tags.current, round, () => controller.getState(), studied);
    surface.after = (anchors, travelling) =>
      names.place(anchors, travelling, [surface.width, surface.height]);
    const undo = [
      controller.subscribe(sync),
      controller.onTick((tick) => surface.seek(tick)),
      controller.onTurn((by) => surface.turn(by)),
    ];
    document.fonts?.ready.then(() => {
      names.measure();
      surface.seek(controller.tick());
    });
    return () => {
      size.disconnect();
      for (const stop of undo) stop();
      surface.after = null;
      names.hide();
    };
  }, [surface, controller, framed, studied]);

  // The page around it: its size, its theme, the hand, and whether it is in sight.
  useEffect(() => {
    const box = host.current;
    if (!box || !surface || !controller) return;
    const size = new ResizeObserver(() => surface.resize());
    size.observe(box);
    const unwatch = watchTheme(() => {
      if (probe.current && played) surface.paint(readPalette(probe.current, played));
    });
    const sight = new IntersectionObserver(([entry]) =>
      controller.setVisible(entry?.isIntersecting ?? true),
    );
    sight.observe(box);
    let from: { x: number; y: number } | null = null;
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      from = { x: event.clientX, y: event.clientY };
      box.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!from) return;
      controller.turn({
        yaw: (from.x - event.clientX) * 0.3,
        // A finger going up or down scrolls the page.
        pitch: event.pointerType === "touch" ? 0 : (event.clientY - from.y) * 0.2,
      });
      from = { x: event.clientX, y: event.clientY };
    };
    const up = () => {
      from = null;
    };
    if (surface.kind === "model") {
      box.addEventListener("pointerdown", down);
      box.addEventListener("pointermove", move);
      box.addEventListener("pointerup", up);
      box.addEventListener("pointercancel", up);
    }
    return () => {
      size.disconnect();
      sight.disconnect();
      unwatch();
      controller.setVisible(true);
      box.removeEventListener("pointerdown", down);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerup", up);
      box.removeEventListener("pointercancel", up);
    };
  }, [surface, controller, played]);

  /** Asked for again, then with the page: after a new release, only a new page knows where the
   * drawing is. */
  function again() {
    if (tried.current) return location.reload();
    tried.current = true;
    setBroken(false);
    setAttempt((n) => n + 1);
  }

  const said = problem
    ? words[problem]
    : !shown
      ? broken
        ? words.failed
        : slow
          ? words.loading
          : null
      : (notes &&
          [
            surface.kind === "flat" &&
              !plain &&
              (!onModel ? words.unknownMap : unloaded ? words.unloaded : words.flat),
            round?.truncated && words.truncated,
          ]
            .filter(Boolean)
            .join(" ")) ||
        null;

  return (
    <div
      className={cn(
        "@container relative aspect-[4/5] overflow-hidden sm:aspect-[16/11]",
        className,
      )}
      style={stageVars(map) as CSSProperties}
      data-relief={shown ? surface.kind : "still"}
    >
      <span ref={probe} aria-hidden="true" className="hidden" />
      {/* Asked flat, the model's picture is not what is coming. */}
      {!plain && (
        <ReliefStill
          map={map}
          theme={theme}
          lazy={lazy}
          className={cn(
            "transition-opacity duration-500 motion-reduce:transition-none",
            shown && "opacity-0",
          )}
        />
      )}
      <div
        ref={host}
        role="img"
        aria-label={words.label}
        className={cn(
          "absolute inset-0 transition-opacity duration-500 motion-reduce:transition-none",
          !shown && "opacity-0",
          surface?.kind === "model" && "cursor-grab touch-pan-y active:cursor-grabbing",
        )}
      />
      {faded && (
        // Laid over the picture and under the names: it is drawn once, where a mask would be worked
        // out again at each frame.
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 [background:linear-gradient(90deg,var(--rl-ground),transparent_7%,transparent_93%,var(--rl-ground)),linear-gradient(0deg,var(--rl-ground),transparent_7%,transparent_93%,var(--rl-ground))]"
        />
      )}
      <div
        ref={tags}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        {round && <Names round={round} words={words} named={named} />}
      </div>
      {legend && round && (
        <p
          ref={key}
          className="pointer-events-none absolute bottom-2 left-2.5 flex flex-wrap gap-x-3 bg-(--rl-ground)/80 px-1.5 py-0.5 text-[0.8125rem] text-(--rl-ink) max-md:max-w-[calc(100%-7rem)]"
        >
          {legend.map(({ side, text }) => (
            <span key={side} className="inline-flex items-center gap-1.5">
              <SideMark
                side={side}
                className={cn(side === "CT" && "text-(--rl-ct)", side === "T" && "text-(--rl-t)")}
              />
              {text}
            </span>
          ))}
        </p>
      )}
      <p
        role="status"
        className="absolute inset-x-4 top-3 mx-auto w-fit max-w-full bg-(--rl-ground) text-center text-sm text-(--rl-ink)"
      >
        {said && <span className="inline-block px-3 py-1.5">{said}</span>}
        {(problem === "failed" ? onRetry : !problem && !shown && broken && words.retry) && (
          <button
            type="button"
            onClick={problem ? onRetry : again}
            className="mr-2 min-h-10 px-2 font-semibold underline underline-offset-3"
          >
            {words.retry}
          </button>
        )}
      </p>
    </div>
  );
}

/** The names and the distance, placed on the picture by `labelling`. */
function Names({
  round,
  words,
  named = Number.POSITIVE_INFINITY,
}: {
  round: ReliefRound;
  words: ReliefWords;
  named?: number | undefined;
}) {
  const cast = castOf(round, round.moment);
  const players =
    named < round.players.length
      ? round.players.filter(({ id }) => cast.slice(0, named).includes(id))
      : round.players;
  const metres = round.death?.mate?.metres;
  return (
    <>
      {metres !== undefined && (
        <span
          data-gap=""
          className="invisible absolute top-0 left-0 font-bold tracking-tighter whitespace-nowrap text-(--rl-ink) tabular-nums will-change-transform [font-size:clamp(1.75rem,9cqw,3.25rem)] data-away:tracking-tight data-away:[font-size:clamp(1.125rem,3.5cqw,1.5rem)] [line-height:1] [text-shadow:0_0_4px_var(--rl-ground),0_0_14px_var(--rl-ground)]"
        >
          {words.metres.replace("{metres}", String(Math.floor(metres)))}
        </span>
      )}
      {players.map(({ id, name, side, mine }) => (
        <span
          key={id}
          data-player={id}
          className={cn(
            "group/name invisible absolute top-0 left-0 inline-flex items-center gap-1.5 whitespace-nowrap will-change-transform",
            mine
              ? "bg-(--rl-ink) px-2.5 py-0.5 text-[0.9375rem] font-semibold text-(--rl-ground)"
              : "bg-(--rl-ground)/82 px-1.5 text-(--rl-ink)",
            !mine && (cast.includes(id) ? "text-[0.9375rem] font-semibold" : "text-[0.8125rem]"),
          )}
        >
          <SideMark
            side={side}
            className={cn("size-2", !mine && (side === "CT" ? "text-(--rl-ct)" : "text-(--rl-t)"))}
          />
          <span className="max-w-[9rem] truncate">{mine ? words.you : name}</span>
          <span className="hidden text-xs font-normal group-data-away/name:inline">
            {words.otherStorey}
          </span>
          <i className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-current [scale:0_1]" />
        </span>
      ))}
    </>
  );
}

/** The rounds played since the page opened, or an action of theirs chosen: the distance has been
 * read. It stays small when the model takes the place of its sketch. */
const begun = new WeakSet<ReliefRound>();

interface Tag extends Label {
  element: HTMLElement;
  id: string | null;
  bar: HTMLElement | null;
  /** Its size with `data-away`: "other level" beside a name, or the distance written small. */
  far: [number, number];
  near: [number, number];
  /** What was last written to the page. */
  wrote: string | null;
  hp: number;
  away: boolean;
}

/** Puts the names beside their pieces. The page is written to only when something moved, and the
 * sizes are read beforehand: a frame never lays the page out. */
function labelling(
  host: HTMLElement,
  round: ReliefRound,
  state: () => ReliefState,
  shrinks: boolean,
) {
  const find = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];
  const tags = new Map<string, Tag>();
  let gap: Tag | null = null;
  const tag = (element: HTMLElement, id: string | null): Tag => {
    // The element may have served another round.
    const bar = element.querySelector("i");
    if (bar) bar.style.scale = "0 1";
    return {
      element,
      id,
      bar,
      anchor: null,
      size: [0, 0],
      far: [0, 0],
      near: [0, 0],
      hard: false,
      side: null,
      mine: id !== null && id === round.me,
      wrote: null,
      hp: 100,
      away: false,
    };
  };
  for (const element of find("[data-player]")) {
    const id = element.dataset.player ?? "";
    tags.set(id, tag(element, id));
  }
  const [distance] = find("[data-gap]");
  if (distance) gap = { ...tag(distance, null), hard: true };

  /** Both sizes of every name, read together: no frame has to. */
  const measure = () => {
    const all = [...tags.values(), ...(gap ? [gap] : [])];
    const read = ({ element }: Tag): [number, number] => [
      element.offsetWidth,
      element.offsetHeight,
    ];
    for (const one of all) one.element.setAttribute("data-away", "");
    const far = all.map(read);
    for (const one of all) one.element.removeAttribute("data-away");
    const near = all.map(read);
    all.forEach((one, i) => {
      one.far = far[i] ?? one.far;
      one.near = near[i] ?? one.near;
      one.size = one.away ? one.far : one.near;
      one.element.toggleAttribute("data-away", one.away);
    });
  };
  measure();

  let settled = 0;
  /** The labels in the order they are placed, for the moment on show. */
  let order: Tag[] = [];
  let ordered: ReliefState["moment"] | null = null;
  const arrange = (moment: ReliefState["moment"]) => {
    ordered = moment;
    const cast = castOf(round, moment);
    const first = cast.flatMap((id) => tags.get(id) ?? []);
    const others = [...tags.values()].filter((one) => !first.includes(one));
    first.forEach((one, i) => {
      one.hard = i < 2;
    });
    for (const one of others) one.hard = false;
    order = [...first.slice(0, 2), ...(gap ? [gap] : []), ...first.slice(2), ...others];
  };
  const write = (one: Tag, at: [number, number] | null) => {
    const to = at && `${Math.round(at[0] * 2) / 2}px ${Math.round(at[1] * 2) / 2}px`;
    if (to === one.wrote) return;
    if (!to || !one.wrote) one.element.style.visibility = to ? "visible" : "hidden";
    if (to) one.element.style.translate = to;
    one.wrote = to;
  };

  return {
    measure,
    hide: () => {
      for (const one of order) write(one, null);
    },
    place: ({ players, line }: Anchors, travelling: boolean, frame: [number, number]) => {
      const { moment, playing } = state();
      if (moment !== ordered) arrange(moment);
      if (gap && shrinks) {
        if (playing || moment !== round.moment) begun.add(round);
        const small = begun.has(round);
        if (small !== gap.away) {
          gap.away = small;
          gap.element.toggleAttribute("data-away", small);
          gap.size = small ? gap.far : gap.near;
        }
      }
      for (const [id, one] of tags) {
        const at = players.get(id) ?? null;
        one.anchor = at && (id === round.me || at.down < NAMED) ? at : null;
        if (!at) continue;
        if (at.away !== one.away) {
          one.away = at.away;
          one.element.toggleAttribute("data-away", at.away);
          one.size = at.away ? one.far : one.near;
        }
        // Life, once some is lost: a thin rule under the name.
        const hp = at.down >= 0 ? 0 : at.hp;
        if (hp !== one.hp && one.bar) {
          one.hp = hp;
          one.bar.style.scale = `${hp >= 100 ? 0 : hp / 100} 1`;
        }
      }
      const middle = line?.[Math.floor(line.length / 2)];
      if (gap) gap.anchor = middle ? { x: middle[0], y: middle[1], room: 8 } : null;
      const now = performance.now();
      let places = order.map((one) => follow(one, frame));
      if ((!playing && !travelling) || now - settled > SETTLE_EVERY || collide(order, places)) {
        settled = now;
        settle(order, frame, line ?? []).forEach((side, i) => {
          const one = order[i];
          if (one) one.side = side;
        });
        places = order.map((one) => follow(one, frame));
      }
      order.forEach((one, i) => {
        write(one, places[i] ?? null);
      });
    },
  };
}
