// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { CircleCheck, OctagonX } from "lucide-react";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { discordAction } from "@/app/teams/discord-actions";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  DISCORD_LOCALES,
  DISCORD_MODES,
  DISCORD_START,
  type DiscordLocale,
  type DiscordMode,
  WEBHOOK_MAX,
  WEBHOOK_PATTERN,
} from "@/lib/team-discord";

export interface DiscordLabels {
  help: string;
  secret: string;
  webhook: string;
  webhookHint: string;
  mode: string;
  modes: Record<DiscordMode, { label: string; hint: string }>;
  locale: string;
  locales: Record<DiscordLocale, string>;
  link: string;
  save: string;
  test: string;
  replace: string;
  replaceLead: string;
  replaceButton: string;
  remove: string;
  removeFor: string;
  removeConfirm: string;
  removeYes: string;
  cancel: string;
  done: Record<string, string>;
  errors: Record<string, string>;
}

const control = "h-9 rounded-md border border-input bg-card px-2.5 text-sm";

/**
 * What a member who manages Discord does with the team's channel: link it (the webhook's address,
 * when to post and in which language), then change those settings, send a test, replace the
 * address or remove the channel. The address is typed in a password field and sent once: nothing
 * gives it back, and its field is empty again after every answer, a refusal included.
 */
export function DiscordControls({
  slug,
  link,
  broken,
  defaultLocale,
  labels,
}: {
  slug: string;
  /** The linked channel's settings, `null` when none is linked. */
  link: { mode: DiscordMode; locale: DiscordLocale } | null;
  /** Discord no longer knows the webhook, or refuses what it is sent: the form for a new address
   * shows at once. */
  broken: boolean;
  /** The language offered for a first link: the page's. */
  defaultLocale: DiscordLocale;
  labels: DiscordLabels;
}) {
  const [state, action, pending] = useActionState(discordAction, DISCORD_START);
  const [replacing, setReplacing] = useState(broken);
  const id = useId();
  const replaceToggle = useRef<HTMLButtonElement>(null);
  const linked = link !== null;
  // Another channel, or one Discord stopped knowing: the form for a new address follows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new link starts closed too
  useEffect(() => setReplacing(broken), [broken, linked]);
  // A new address was taken: its form closes, and the focus goes back to what opened it.
  useEffect(() => {
    if (state.done !== "replaced") return;
    setReplacing(false);
    replaceToggle.current?.focus();
  }, [state]);
  const refusedAddress =
    state.intent === "link" &&
    (state.error === "webhook_invalid" ||
      state.error === "webhook_not_found" ||
      state.error === "webhook_unusable");
  const message = state.error
    ? (labels.errors[state.error] ?? labels.errors.failed)
    : state.done
      ? labels.done[state.done]
      : null;

  const address = (
    <div className="flex w-full flex-col gap-1">
      <label htmlFor={`${id}-webhook`} className="text-sm font-medium">
        {labels.webhook}
      </label>
      <input
        id={`${id}-webhook`}
        name="webhook_url"
        type="password"
        required
        maxLength={WEBHOOK_MAX}
        pattern={`\\s*${WEBHOOK_PATTERN}\\s*`}
        title={labels.webhookHint}
        // A secret, though not a password: nothing should offer to keep it.
        autoComplete="off"
        data-1p-ignore=""
        data-lpignore="true"
        data-bwignore=""
        autoCapitalize="none"
        spellCheck={false}
        aria-describedby={`${id}-webhook-hint ${id}-secret${refusedAddress ? ` ${id}-answer` : ""}`}
        aria-invalid={refusedAddress || undefined}
        className={`${control} w-full max-w-xl font-mono aria-invalid:border-destructive`}
      />
      <span id={`${id}-webhook-hint`} className="text-xs break-words text-muted-foreground">
        {labels.webhookHint}
      </span>
    </div>
  );

  const settings = (mode: DiscordMode, locale: DiscordLocale) => (
    <>
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 p-0">
        <legend className="mb-1.5 p-0 text-sm font-medium">{labels.mode}</legend>
        {DISCORD_MODES.map((value) => (
          <label key={value} className="flex items-start gap-2.5 text-sm">
            <input
              type="radio"
              name="mode"
              value={value}
              defaultChecked={value === mode}
              required
              aria-describedby={`${id}-mode-${value}`}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span className="flex min-w-0 flex-col">
              {labels.modes[value].label}
              <span id={`${id}-mode-${value}`} className="text-xs text-muted-foreground">
                {labels.modes[value].hint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col items-start gap-1">
        <label htmlFor={`${id}-locale`} className="text-sm font-medium">
          {labels.locale}
        </label>
        <select
          // A select keeps its first default through a form's reset: a new one takes a new select.
          key={locale}
          id={`${id}-locale`}
          name="locale"
          defaultValue={locale}
          className={`${control} min-w-40`}
        >
          {DISCORD_LOCALES.map((value) => (
            <option key={value} value={value}>
              {labels.locales[value]}
            </option>
          ))}
        </select>
      </div>
    </>
  );

  // The choices of a refused form stay; otherwise the channel's own, or the usual ones.
  const mode = state.mode ?? link?.mode ?? "match";
  const locale = state.locale ?? link?.locale ?? defaultLocale;

  return (
    <div className="flex flex-col gap-4">
      {link ? (
        <>
          <form action={action} className="flex flex-col items-start gap-4">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="intent" value="settings" />
            {settings(mode, locale)}
            <Button type="submit" variant="outline" disabled={pending}>
              {labels.save}
            </Button>
          </form>
          <div className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-4">
            <form action={action}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="intent" value="test" />
              <Button type="submit" variant="outline" disabled={pending}>
                {labels.test}
              </Button>
            </form>
            <Button
              ref={replaceToggle}
              type="button"
              variant="outline"
              aria-expanded={replacing}
              aria-controls={`${id}-replace`}
              onClick={() => setReplacing((open) => !open)}
            >
              {labels.replace}
            </Button>
            <form action={action}>
              <input type="hidden" name="slug" value={slug} />
              <ConfirmSubmit
                label={labels.remove}
                labelFor={labels.removeFor}
                question={labels.removeConfirm}
                confirm={labels.removeYes}
                cancel={labels.cancel}
                name="intent"
                value="remove"
              />
            </form>
          </div>
          <form
            id={`${id}-replace`}
            action={action}
            hidden={!replacing}
            className={cn(
              "flex-col items-start gap-3 rounded-md border border-border bg-background p-3",
              replacing && "flex",
            )}
          >
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="intent" value="link" />
            <input type="hidden" name="replace" value="1" />
            <input type="hidden" name="mode" value={link.mode} />
            <input type="hidden" name="locale" value={link.locale} />
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
              {labels.replaceLead} <span id={`${id}-secret`}>{labels.secret}</span>
            </p>
            {replacing && address}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                {labels.replaceButton}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setReplacing(false)}>
                {labels.cancel}
              </Button>
            </div>
          </form>
        </>
      ) : (
        <form action={action} className="flex flex-col items-start gap-4">
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="intent" value="link" />
          <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
            {labels.help} <span id={`${id}-secret`}>{labels.secret}</span>
          </p>
          {address}
          {settings(mode, locale)}
          <Button type="submit" disabled={pending}>
            {labels.link}
          </Button>
        </form>
      )}
      <div aria-live="polite">
        {message && (
          <p
            key={state.seq}
            id={`${id}-answer`}
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-sm",
              state.error ? "border-destructive/40 text-destructive" : "border-border bg-card",
            )}
          >
            {state.error ? (
              <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-win" />
            )}
            <span className="min-w-0 break-words">{message}</span>
          </p>
        )}
      </div>
    </div>
  );
}
