// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { OctagonX } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useId, useState } from "react";
import { type LineupState, saveLineup } from "@/app/teams/stratbook-actions";
import { HiddenFields } from "@/components/hidden-fields";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  errorField,
  GRENADES,
  type LineupError,
  type LineupFields,
  SETPOS_MAX,
  SIDES,
  SITES,
  TEXT_MAX,
  THROWS,
  TITLE_MAX,
  VIDEO_URL_MAX,
} from "@/lib/stratbook";

const START: LineupState = { error: null };
const FIELD =
  "h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm aria-invalid:border-destructive";
const LABEL = "text-[0.8125rem] font-medium";
const HINT = "text-xs text-muted-foreground";

export interface LineupFormLabels {
  title: string;
  titleHint: string;
  side: string;
  site: string;
  grenade: string;
  throw: string;
  from: string;
  fromHint: string;
  aim: string;
  aimHint: string;
  setpos: string;
  setposHint: string;
  videoUrl: string;
  videoUrlHint: string;
  /** Said on a new lineup: the clip comes after. */
  clipHint: string | null;
  submit: string;
  cancel: string;
  sides: Record<(typeof SIDES)[number], string>;
  sites: Record<(typeof SITES)[number], string>;
  grenades: Record<(typeof GRENADES)[number], string>;
  throws: Record<(typeof THROWS)[number], string>;
  errors: Record<LineupError, string>;
}

/** One choice among a few, as a row of radio buttons drawn as a segmented control: the arrow keys
 * move within it, the chosen one is filled and bold (not the colour alone). */
export function Choice<T extends string>({
  name,
  legend,
  options,
  labels,
  value,
  onChange,
}: {
  name: string;
  legend: string;
  options: readonly T[];
  labels: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className={cn(LABEL, "mb-1.5")}>{legend}</legend>
      <div className="inline-flex max-w-full flex-wrap overflow-hidden rounded-md border border-border">
        {options.map((option) => (
          <label
            key={option}
            className={cn(
              "-ml-px flex h-8 cursor-pointer items-center border-l border-border px-3 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-ring",
              value === option && "bg-highlight-soft font-semibold",
            )}
          >
            <input
              type="radio"
              // Grouped for the arrow keys only: the form sends the choice from its state (a
              // hidden field), since React resets these buttons to their first value after a
              // refusal while the state keeps the member's choice.
              name={name}
              value={option}
              checked={value === option}
              onChange={() => onChange(option)}
              className="sr-only"
            />
            {labels[option]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * A lineup's form: a new one on the page's map, or the whole of an existing one. What is typed is
 * held here, so that a refusal (a title too long, a command that is not `setpos`, the server
 * away) leaves it in the fields with the reason beside the field it is about; once written, the
 * page comes back to the lineup. The clip is not the form's: it is sent from the lineup's page.
 */
export function LineupForm({
  slug,
  lineupId,
  initial,
  cancelHref,
  labels,
}: {
  slug: string;
  /** The lineup edited; none for a new one. */
  lineupId?: string;
  initial: LineupFields;
  cancelHref: string;
  labels: LineupFormLabels;
}) {
  const [state, action, pending] = useActionState(saveLineup, START);
  const [fields, setFields] = useState(initial);
  const ids = useId();
  // After a refusal React resets the form, which puts the radio buttons back on their first
  // value: they are drawn anew from the state, so that what is checked is what is shown.
  const [round, setRound] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per answer of the action
  useEffect(() => setRound((n) => n + 1), [state]);
  const set = (name: keyof LineupFields) => (value: string) =>
    setFields((current) => ({ ...current, [name]: value }));
  const wrong = state.error ? errorField(state.error) : null;
  const errorId = `${ids}-error`;
  const about = (field: NonNullable<typeof wrong>, hint?: string) =>
    [hint, wrong === field ? errorId : null].filter(Boolean).join(" ") || undefined;
  const message = state.error && (
    <p id={errorId} role="alert" className="flex items-start gap-2 text-sm text-destructive">
      <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      {labels.errors[state.error]}
    </p>
  );
  return (
    <form action={action} className="flex flex-col gap-4">
      <HiddenFields
        values={{
          slug,
          map: fields.map,
          side: fields.side,
          site: fields.site,
          grenade: fields.grenade,
          throw: fields.throw,
          ...(lineupId ? { id: lineupId } : {}),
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
        <Choice
          key={`site-${round}`}
          name={`${ids}-site`}
          legend={labels.site}
          options={SITES}
          labels={labels.sites}
          value={fields.site as (typeof SITES)[number]}
          onChange={set("site")}
        />
      </div>
      <Choice
        key={`grenade-${round}`}
        name={`${ids}-grenade`}
        legend={labels.grenade}
        options={GRENADES}
        labels={labels.grenades}
        value={fields.grenade as (typeof GRENADES)[number]}
        onChange={set("grenade")}
      />
      <Choice
        key={`throw-${round}`}
        name={`${ids}-throw`}
        legend={labels.throw}
        options={THROWS}
        labels={labels.throws}
        value={fields.throw as (typeof THROWS)[number]}
        onChange={set("throw")}
      />
      {wrong === "place" && message}

      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${ids}-from`} className={LABEL}>
            {labels.from}
          </label>
          <textarea
            id={`${ids}-from`}
            name="from_text"
            rows={2}
            maxLength={TEXT_MAX}
            value={fields.from_text}
            onChange={(event) => set("from_text")(event.target.value)}
            aria-invalid={wrong === "texts" || undefined}
            aria-describedby={about("texts", `${ids}-from-hint`)}
            className={cn(FIELD, "h-auto min-h-16 py-2")}
          />
          <p id={`${ids}-from-hint`} className={HINT}>
            {labels.fromHint}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${ids}-aim`} className={LABEL}>
            {labels.aim}
          </label>
          <textarea
            id={`${ids}-aim`}
            name="aim_text"
            rows={2}
            maxLength={TEXT_MAX}
            value={fields.aim_text}
            onChange={(event) => set("aim_text")(event.target.value)}
            aria-invalid={wrong === "texts" || undefined}
            aria-describedby={about("texts", `${ids}-aim-hint`)}
            className={cn(FIELD, "h-auto min-h-16 py-2")}
          />
          <p id={`${ids}-aim-hint`} className={HINT}>
            {labels.aimHint}
          </p>
        </div>
        {wrong === "texts" && <div className="sm:col-span-2">{message}</div>}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${ids}-setpos`} className={LABEL}>
          {labels.setpos}
        </label>
        <input
          id={`${ids}-setpos`}
          name="setpos"
          maxLength={SETPOS_MAX + 20}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          translate="no"
          placeholder="setpos 0 0 0; setang 0 0"
          value={fields.setpos}
          onChange={(event) => set("setpos")(event.target.value)}
          aria-invalid={wrong === "setpos" || undefined}
          aria-describedby={about("setpos", `${ids}-setpos-hint`)}
          className={cn(FIELD, "font-mono text-[0.8125rem]")}
        />
        <p id={`${ids}-setpos-hint`} className={HINT}>
          {labels.setposHint}
        </p>
        {wrong === "setpos" && message}
      </div>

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
      {state.error && wrong === null && message}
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
