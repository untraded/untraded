// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ArrowDown, ArrowUp, OctagonX, Plus, X } from "lucide-react";
import Link from "next/link";
import {
  type KeyboardEvent,
  type ReactNode,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type PlanState, savePlan } from "@/app/teams/stratbook-actions";
import { HiddenFields } from "@/components/hidden-fields";
import { Choice } from "@/components/stratbook/lineup-form";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { SIDES, SITES, STRAT_KINDS, TEXT_MAX, TITLE_MAX, VIDEO_URL_MAX } from "@/lib/stratbook";
import {
  GAME_ROLES,
  NOTES_MAX,
  type PlanError,
  type PlanField,
  type PlanRow,
  type PlanType,
  ROWS_MAX,
  TIMING_MAX,
} from "@/lib/stratbook-plans";

const START: PlanState = { error: null, field: null };
const FIELD =
  "h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm aria-invalid:border-destructive";
const LABEL = "text-[0.8125rem] font-medium";
const HINT = "text-xs text-muted-foreground";

/** The words of one ordered list of the form (a strat's steps, an exec's tasks or its steps).
 * Those about a row take its place as `{n}`. */
export interface RowLabels {
  legend: string;
  hint: string;
  add: string;
  /** Said in place of the button once the list is full. */
  full: string;
  text: string;
  who: string;
  lineup: string;
  up: string;
  down: string;
  remove: string;
  /** Announced after a move, with `{n}` the new place. */
  moved: string;
  removed: string;
}

export interface PlanFormLabels {
  title: string;
  titleHint: string;
  side: string;
  site: string;
  kind: string;
  timing: string;
  timingHint: string;
  notes: string;
  notesHint: string;
  tags: string;
  tagsHint: string;
  videoUrl: string;
  videoUrlHint: string;
  /** Said on a new element: the clip comes after. */
  clipHint: string | null;
  submit: string;
  cancel: string;
  everyone: string;
  rolesGroup: string;
  playersGroup: string;
  /** A player who left the roster, with `{name}`. */
  former: string;
  noLineup: string;
  sides: Record<(typeof SIDES)[number], string>;
  sites: Record<(typeof SITES)[number], string>;
  kinds: Record<(typeof STRAT_KINDS)[number], string>;
  roles: Record<(typeof GAME_ROLES)[number], string>;
  /** A strat's steps, or an exec's tasks. */
  rows: RowLabels;
  /** An exec's steps. */
  steps: RowLabels;
  errors: Record<PlanError, string>;
}

/** What the form starts from: the element edited, or a new one's defaults. */
export interface PlanInitial {
  side: string;
  site: string;
  kind: string;
  title: string;
  timing: string;
  notes: string;
  tags: string;
  video_url: string;
  rows: PlanRow[];
  steps: string[];
}

type Keyed<T> = T & { key: number };

/** Enter in a row's field does not send the whole form: a list is written row after row, and a
 * save by accident would close it. The form is sent from its button. */
function keepForm(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter") event.preventDefault();
}

function place(template: string, n: number): string {
  return template.replace("{n}", () => String(n));
}

/**
 * One ordered list of the form: its rows in order, each with buttons to move it up or down and to
 * remove it, then the button that adds one (12 at most). Everything is a button or a field, so
 * the keyboard does it all; a move keeps the focus on the row's button and is announced, a removal
 * sends the focus to the button that adds a row.
 */
function RowList<T>({
  items,
  setItems,
  blank,
  labels,
  invalid,
  describedBy,
  errorId,
  wide,
  children,
}: {
  items: Keyed<T>[];
  setItems: (next: Keyed<T>[]) => void;
  blank: () => Keyed<T>;
  labels: RowLabels;
  invalid: boolean;
  /** The id its hint takes. */
  describedBy: string;
  /** The id of the refusal's message, said with the list when it is about it. */
  errorId: string;
  /** Whether a row has a column before its text (who it is for). */
  wide: boolean;
  /** A row's fields; the one marked `data-first` takes the focus when the row is added. */
  children: (item: Keyed<T>, index: number, update: (change: Partial<T>) => void) => ReactNode;
}) {
  const list = useRef<HTMLFieldSetElement>(null);
  const [said, setSaid] = useState("");
  /** Where the focus goes once the list is drawn again: the first of these that can take it. */
  const focus = useRef<string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: after each change of the list
  useEffect(() => {
    // A row moved to the top has no "up" left: its "down" takes the focus.
    focus.current
      .map((selector) => list.current?.querySelector<HTMLButtonElement>(selector))
      .find((element) => element && !element.disabled)
      ?.focus();
    focus.current = [];
  }, [items]);

  function move(index: number, by: -1 | 1) {
    const to = index + by;
    const moved = items[index];
    const other = items[to];
    if (!moved || !other) return;
    const next = [...items];
    next[index] = other;
    next[to] = moved;
    const [first, second] = by === -1 ? ["up", "down"] : ["down", "up"];
    focus.current = [first, second].map((way) => `[data-row="${moved.key}"] [data-move="${way}"]`);
    setSaid(place(labels.moved, to + 1));
    setItems(next);
  }

  function remove(index: number) {
    focus.current = ["[data-add]"];
    setSaid(place(labels.removed, index + 1));
    setItems(items.filter((_, i) => i !== index));
  }

  function add() {
    const row = blank();
    focus.current = [`[data-row="${row.key}"] [data-first]`];
    setItems([...items, row]);
  }

  return (
    <fieldset
      ref={list}
      aria-describedby={invalid ? `${describedBy} ${errorId}` : describedBy}
      className="flex min-w-0 flex-col gap-2"
    >
      <legend className={cn(LABEL, "mb-1.5")}>{labels.legend}</legend>
      {items.length > 0 && (
        <ol className="flex flex-col gap-1.5">
          {items.map((item, index) => (
            <li
              key={item.key}
              data-row={item.key}
              className={cn(
                "grid items-start gap-x-2 gap-y-1.5 rounded-md border bg-background p-2",
                invalid ? "border-destructive/60" : "border-line-soft",
                wide
                  ? "grid-cols-[1.25rem_minmax(0,1fr)_auto] sm:grid-cols-[1.25rem_11rem_minmax(0,1fr)_auto]"
                  : "grid-cols-[1.25rem_minmax(0,1fr)_auto]",
              )}
            >
              <span
                aria-hidden="true"
                className="pt-2 text-xs font-medium text-muted-foreground tabular-nums"
              >
                {index + 1}
              </span>
              {children(item, index, (change) =>
                setItems(items.map((it, i) => (i === index ? { ...it, ...change } : it))),
              )}
              <span
                className={cn(
                  "flex items-center gap-0.5 pt-0.5",
                  wide && "max-sm:col-start-3 max-sm:row-start-1",
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-move="up"
                  disabled={index === 0}
                  aria-label={place(labels.up, index + 1)}
                  title={place(labels.up, index + 1)}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-move="down"
                  disabled={index === items.length - 1}
                  aria-label={place(labels.down, index + 1)}
                  title={place(labels.down, index + 1)}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={place(labels.remove, index + 1)}
                  title={place(labels.remove, index + 1)}
                  onClick={() => remove(index)}
                >
                  <X aria-hidden="true" />
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-add
          disabled={items.length >= ROWS_MAX}
          onClick={add}
        >
          <Plus aria-hidden="true" />
          {labels.add}
        </Button>
        <p id={describedBy} className={HINT}>
          {items.length >= ROWS_MAX ? labels.full : labels.hint}
        </p>
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </fieldset>
  );
}

/**
 * A strat's or an exec's form: a new one on the page's map, or the whole of an existing one. What
 * is typed is held here, lists included, so that a refusal leaves it in place with the reason
 * beside the part it is about; once written, the page comes back to the element. The lists are
 * sent as JSON in hidden fields, read again by the action (`readStrat`, `readExec`). The clip is
 * not the form's: it is sent from the element's page.
 */
export function PlanForm({
  type,
  slug,
  map,
  planId,
  initial,
  players,
  lineups,
  cancelHref,
  labels,
}: {
  type: PlanType;
  slug: string;
  map: string;
  /** The element edited; none for a new one. */
  planId?: string;
  initial: PlanInitial;
  /** The players a row can be given to (`playerChoices`). */
  players: { user_id: string; name: string; former: boolean }[];
  /** The map's lineups an exec's task can name, already worded. */
  lineups: { id: string; label: string }[];
  cancelHref: string;
  labels: PlanFormLabels;
}) {
  const [state, action, pending] = useActionState(savePlan, START);
  const ids = useId();
  // The rows the form starts with are keyed by their place, the same on the server and in the
  // browser; those added later count on from above any place.
  const nextKey = useRef(ROWS_MAX * 10);
  const keyed = <T,>(value: T): Keyed<T> => {
    nextKey.current += 1;
    return { ...value, key: nextKey.current };
  };
  const placed = <T,>(value: T, index: number): Keyed<T> => ({ ...value, key: index });
  const [fields, setFields] = useState(() => ({
    side: initial.side,
    site: initial.site,
    kind: initial.kind,
    title: initial.title,
    timing: initial.timing,
    notes: initial.notes,
    tags: initial.tags,
    video_url: initial.video_url,
  }));
  const [rows, setRows] = useState(() =>
    (initial.rows.length > 0 ? initial.rows : [{ who: "", text: "", lineup: "" }]).map(placed),
  );
  const [steps, setSteps] = useState(() => initial.steps.map((text, i) => placed({ text }, i)));
  // After a refusal React resets the form, which puts the radio buttons and the lists' menus back
  // on their first value: they are drawn anew from the state (see `LineupForm`).
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per answer of the action
  useEffect(() => setRound((n) => n + 1), [state]);
  const set = (name: keyof typeof fields) => (value: string) =>
    setFields((current) => ({ ...current, [name]: value }));
  const wrong: PlanField | "form" | null = state.error ? (state.field ?? "form") : null;
  const errorId = `${ids}-error`;
  const about = (field: PlanField, hint: string) =>
    [hint, wrong === field ? errorId : null].filter(Boolean).join(" ");
  const message = state.error && (
    <p id={errorId} role="alert" className="flex items-start gap-2 text-sm text-destructive">
      <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      {labels.errors[state.error]}
    </p>
  );
  const exec = type === "exec";

  return (
    <form action={action} className="flex flex-col gap-4">
      <HiddenFields
        values={{
          type,
          slug,
          map,
          side: fields.side,
          site: fields.site,
          kind: fields.kind,
          rows: JSON.stringify(rows.map(({ who, text, lineup }) => ({ who, text, lineup }))),
          steps: JSON.stringify(steps.map((step) => step.text)),
          ...(planId ? { id: planId } : {}),
        }}
      />
      <div className="flex flex-col gap-1">
        <label htmlFor={`${ids}-title`} className={LABEL}>
          {labels.title}
        </label>
        <input
          id={`${ids}-title`}
          name="title"
          required
          maxLength={TITLE_MAX}
          autoComplete="off"
          value={fields.title}
          onChange={(event) => set("title")(event.target.value)}
          aria-invalid={wrong === "title" || undefined}
          aria-describedby={about("title", `${ids}-title-hint`)}
          className={FIELD}
        />
        <p id={`${ids}-title-hint`} className={HINT}>
          {labels.titleHint}
        </p>
        {wrong === "title" && message}
      </div>

      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <Choice
          key={`side-${round}`}
          name={`${ids}-side`}
          legend={labels.side}
          options={SIDES}
          labels={labels.sides}
          value={fields.side as (typeof SIDES)[number]}
          onChange={set("side")}
        />
        {exec ? (
          <Choice
            key={`site-${round}`}
            name={`${ids}-site`}
            legend={labels.site}
            options={SITES}
            labels={labels.sites}
            value={fields.site as (typeof SITES)[number]}
            onChange={set("site")}
          />
        ) : (
          <Choice
            key={`kind-${round}`}
            name={`${ids}-kind`}
            legend={labels.kind}
            options={STRAT_KINDS}
            labels={labels.kinds}
            value={fields.kind as (typeof STRAT_KINDS)[number]}
            onChange={set("kind")}
          />
        )}
      </div>
      {wrong === "place" && message}

      {exec && (
        <div className="flex flex-col gap-1 sm:max-w-xs">
          <label htmlFor={`${ids}-timing`} className={LABEL}>
            {labels.timing}
          </label>
          <input
            id={`${ids}-timing`}
            name="timing"
            maxLength={TIMING_MAX}
            autoComplete="off"
            value={fields.timing}
            onChange={(event) => set("timing")(event.target.value)}
            aria-invalid={wrong === "timing" || undefined}
            aria-describedby={about("timing", `${ids}-timing-hint`)}
            className={FIELD}
          />
          <p id={`${ids}-timing-hint`} className={HINT}>
            {labels.timingHint}
          </p>
          {wrong === "timing" && message}
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <RowList
          key={`rows-${round}`}
          items={rows}
          setItems={setRows}
          blank={() => keyed({ who: "", text: "", lineup: "" })}
          labels={labels.rows}
          invalid={wrong === "rows"}
          describedBy={`${ids}-rows-hint`}
          errorId={errorId}
          wide
        >
          {(row, index, update) => (
            <>
              <select
                aria-label={place(labels.rows.who, index + 1)}
                value={row.who}
                onChange={(event) => update({ who: event.target.value })}
                className={cn(FIELD, "h-8 min-w-0 px-1.5")}
              >
                <option value="">{labels.everyone}</option>
                <optgroup label={labels.rolesGroup}>
                  {GAME_ROLES.map((role) => (
                    <option key={role} value={`role:${role}`}>
                      {labels.roles[role]}
                    </option>
                  ))}
                </optgroup>
                {players.length > 0 && (
                  <optgroup label={labels.playersGroup}>
                    {players.map((player) => (
                      <option key={player.user_id} value={`player:${player.user_id}`}>
                        {player.former
                          ? labels.former.replace("{name}", () => player.name)
                          : player.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <span className="flex min-w-0 flex-col gap-1.5 max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2">
                <input
                  data-first
                  aria-label={place(labels.rows.text, index + 1)}
                  onKeyDown={keepForm}
                  maxLength={TEXT_MAX}
                  autoComplete="off"
                  value={row.text}
                  onChange={(event) => update({ text: event.target.value })}
                  className={cn(FIELD, "h-8")}
                />
                {exec && lineups.length > 0 && (
                  <select
                    aria-label={place(labels.rows.lineup, index + 1)}
                    value={row.lineup}
                    onChange={(event) => update({ lineup: event.target.value })}
                    className={cn(FIELD, "h-8 min-w-0 px-1.5 text-[0.8125rem]")}
                  >
                    <option value="">{labels.noLineup}</option>
                    {lineups.map((lineup) => (
                      <option key={lineup.id} value={lineup.id}>
                        {lineup.label}
                      </option>
                    ))}
                  </select>
                )}
              </span>
            </>
          )}
        </RowList>
        {wrong === "rows" && message}
      </div>

      {exec && (
        <div className="flex flex-col gap-1.5">
          <RowList
            key={`steps-${round}`}
            items={steps}
            setItems={setSteps}
            blank={() => keyed({ text: "" })}
            labels={labels.steps}
            invalid={wrong === "steps"}
            describedBy={`${ids}-steps-hint`}
            errorId={errorId}
            wide={false}
          >
            {(step, index, update) => (
              <input
                data-first
                aria-label={place(labels.steps.text, index + 1)}
                onKeyDown={keepForm}
                maxLength={TEXT_MAX}
                autoComplete="off"
                value={step.text}
                onChange={(event) => update({ text: event.target.value })}
                className={cn(FIELD, "h-8")}
              />
            )}
          </RowList>
          {wrong === "steps" && message}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor={`${ids}-notes`} className={LABEL}>
          {labels.notes}
        </label>
        <textarea
          id={`${ids}-notes`}
          name="notes"
          rows={3}
          maxLength={NOTES_MAX}
          value={fields.notes}
          onChange={(event) => set("notes")(event.target.value)}
          aria-invalid={wrong === "notes" || undefined}
          aria-describedby={about("notes", `${ids}-notes-hint`)}
          className={cn(FIELD, "h-auto min-h-20 py-2")}
        />
        <p id={`${ids}-notes-hint`} className={HINT}>
          {labels.notesHint}
        </p>
        {wrong === "notes" && message}
      </div>

      {!exec && (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${ids}-tags`} className={LABEL}>
            {labels.tags}
          </label>
          <input
            id={`${ids}-tags`}
            name="tags"
            autoComplete="off"
            value={fields.tags}
            onChange={(event) => set("tags")(event.target.value)}
            aria-invalid={wrong === "tags" || undefined}
            aria-describedby={about("tags", `${ids}-tags-hint`)}
            className={FIELD}
          />
          <p id={`${ids}-tags-hint`} className={HINT}>
            {labels.tagsHint}
          </p>
          {wrong === "tags" && message}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor={`${ids}-video`} className={LABEL}>
          {labels.videoUrl}
        </label>
        <input
          id={`${ids}-video`}
          name="video_url"
          type="url"
          inputMode="url"
          maxLength={VIDEO_URL_MAX}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          value={fields.video_url}
          onChange={(event) => set("video_url")(event.target.value)}
          aria-invalid={wrong === "video_url" || undefined}
          aria-describedby={about("video_url", `${ids}-video-hint`)}
          className={FIELD}
        />
        <p id={`${ids}-video-hint`} className={HINT}>
          {labels.videoUrlHint}
        </p>
        {wrong === "video_url" && message}
      </div>

      {labels.clipHint && <p className={HINT}>{labels.clipHint}</p>}
      {wrong === "form" && message}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {labels.submit}
        </Button>
        <Link href={cancelHref} className={buttonVariants({ variant: "ghost" })}>
          {labels.cancel}
        </Link>
      </div>
    </form>
  );
}
