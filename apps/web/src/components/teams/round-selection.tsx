// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { CircleCheck, OctagonX } from "lucide-react";
import Link from "next/link";
import {
  type ReactNode,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { addRoundsToPlaylist, type SelectionState } from "@/app/teams/review-actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { PLAYLIST_NAME_MAX, type ReviewError, reviewHref } from "@/lib/review";

const START: SelectionState = { error: null, added: null };
const FIELD = "h-8 min-w-0 rounded-md border border-input bg-card px-2 text-sm";

/** The value of the playlist field that creates one. */
const NEW = "new";

/** The playlist last chosen for a team, kept for the browser tab: the form starts again with every
 * search and page, and the next rounds must not land in another playlist. */
const targetKey = (slug: string) => `untraded:rounds-playlist:${slug}`;

function lastTarget(slug: string): string | null {
  try {
    return window.sessionStorage.getItem(targetKey(slug));
  } catch {
    return null;
  }
}

function boxesOf(form: HTMLFormElement | null): HTMLInputElement[] {
  return [...(form?.querySelectorAll<HTMLInputElement>("input[name=rounds]") ?? [])];
}

/**
 * The rounds of a page (`children`, each with its `rounds` checkbox) as a form that puts those
 * ticked in a playlist: one of the team's, or a new one named here. It stays on the list, says
 * what it did and links to the playlist, so that several searches can feed one playlist. A refusal
 * keeps the selection.
 */
export function RoundSelection({
  slug,
  playlists,
  labels,
  children,
}: {
  slug: string;
  playlists: { id: string; name: string }[];
  labels: {
    form: string;
    /** By number of rounds ticked, from none to the whole page. */
    selected: string[];
    /** By number of rounds just added. */
    added: string[];
    selectPage: string;
    clear: string;
    playlist: string;
    newPlaylist: string;
    name: string;
    namePlaceholder: string;
    add: string;
    open: string;
    errors: Record<ReviewError, string>;
  };
  children: ReactNode;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [count, setCount] = useState(0);
  const [target, setTarget] = useState(playlists[0]?.id ?? NEW);
  const [name, setName] = useState("");
  const [state, action, pending] = useActionState(addRoundsToPlaylist, START);
  const done = useRef<HTMLAnchorElement>(null);
  const justAdded = useRef(false);
  const sent = useRef<Set<string> | null>(null);

  function tick(checked: boolean) {
    for (const box of boxesOf(form.current)) box.checked = checked;
    recount();
  }
  function recount() {
    setCount(boxesOf(form.current).filter((box) => box.checked).length);
  }

  const known = playlists.map((p) => p.id).join();
  // Read once shown, the server not having it. A playlist deleted since is not taken back.
  useEffect(() => {
    const last = lastTarget(slug);
    if (last && (last === NEW || known.split(",").includes(last))) setTarget(last);
  }, [slug, known]);
  function choose(playlist: string) {
    setTarget(playlist);
    try {
      window.sessionStorage.setItem(targetKey(slug), playlist);
    } catch {
      // Storage refused: the choice lasts until the next search.
    }
  }

  // Added: the ticks start again, the playlist stays chosen, and the focus goes to its link, the
  // button it was on being gone. Rounds ticked while it was sent stay ticked. On the first render,
  // the browser may have kept ticks of its own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per answer
  useEffect(() => {
    const boxes = boxesOf(form.current);
    if (state.added) {
      for (const box of boxes) {
        if (sent.current?.has(box.value) ?? true) box.checked = false;
      }
      choose(state.added.playlist);
      setName("");
      justAdded.current = !boxes.some((box) => box.checked);
    }
    setCount(boxes.filter((box) => box.checked).length);
  }, [state]);
  // Its link shows once nothing is ticked any more: after that render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the ticks may already be off
  useEffect(() => {
    if (count > 0 || !justAdded.current) return;
    justAdded.current = false;
    done.current?.focus();
  }, [count, state]);

  // The playlist chosen may have been deleted meanwhile.
  const chosen = target === NEW || playlists.some((p) => p.id === target) ? target : NEW;
  const error = `${id}-error`;
  return (
    <form
      ref={form}
      aria-label={labels.form}
      action={action}
      // Sent by hand: React empties a form after its action, and a refusal must keep the ticks.
      onSubmit={(event) => {
        event.preventDefault();
        if (count === 0 || pending) return;
        const data = new FormData(event.currentTarget);
        sent.current = new Set(data.getAll("rounds").map(String));
        startTransition(() => action(data));
      }}
      onChange={recount}
      // Enter on a tick would send the form.
      onKeyDown={(event) => {
        const { target: on } = event;
        if (event.key === "Enter" && on instanceof HTMLInputElement && on.name === "rounds") {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="slug" value={slug} />
      {children}
      <div className="sticky bottom-[calc(3.2rem+env(safe-area-inset-bottom))] z-[5] flex flex-col gap-2 rounded-b-lg border-t border-border bg-panel-head px-3.5 py-2.5 md:bottom-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span
            className="text-sm font-medium tabular-nums [@media(scripting:none)]:hidden"
            aria-live="polite"
          >
            {labels.selected[count]}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => tick(count === 0)}
            className="max-md:h-8 [@media(scripting:none)]:hidden"
          >
            {count === 0 ? labels.selectPage : labels.clear}
          </Button>
          {/* Without script nothing counts the ticks: the fields always show. */}
          <div
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full sm:ml-auto",
              count === 0 && "hidden [@media(scripting:none)]:flex",
            )}
          >
            <label htmlFor={`${id}-playlist`} className="sr-only">
              {labels.playlist}
            </label>
            <select
              id={`${id}-playlist`}
              name="playlist"
              value={chosen}
              onChange={(event) => choose(event.target.value)}
              className={`${FIELD} max-w-56 max-sm:flex-1`}
            >
              {playlists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value={NEW}>{labels.newPlaylist}</option>
            </select>
            {/* Always there without script, where choosing "new" cannot show it. */}
            <input
              name="name"
              aria-label={labels.name}
              required={chosen === NEW}
              maxLength={PLAYLIST_NAME_MAX}
              placeholder={labels.namePlaceholder}
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={state.error === "name_invalid" ? true : undefined}
              aria-describedby={state.error ? error : undefined}
              className={cn(
                FIELD,
                "w-56 max-sm:order-last max-sm:w-full",
                chosen !== NEW && "hidden [@media(scripting:none)]:block",
              )}
            />
            <Button type="submit" size="sm" disabled={pending} className="h-8">
              {labels.add}
            </Button>
          </div>
        </div>
        {state.error && (
          <p id={error} role="alert" className="flex items-start gap-2 text-sm text-destructive">
            <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {labels.errors[state.error]}
          </p>
        )}
        {state.added && count === 0 && (
          <p role="status" className="flex flex-wrap items-center gap-x-2 text-sm">
            <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-win" />
            <span className="min-w-0 break-words">
              {labels.added[state.added.count]} <strong>{state.added.name}</strong>
            </span>
            <Link
              ref={done}
              href={reviewHref(slug, state.added.playlist)}
              className="text-link underline underline-offset-3"
            >
              {labels.open}
            </Link>
          </p>
        )}
      </div>
    </form>
  );
}
