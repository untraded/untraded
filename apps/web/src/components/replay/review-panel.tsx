// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { MessageSquare, OctagonX } from "lucide-react";
import Link from "next/link";
import { memo, useActionState, useEffect, useId, useRef, useState } from "react";
import { commentAtInstant, type InstantCommentState } from "@/app/teams/review-actions";
import { HiddenFields } from "@/components/hidden-fields";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { cn } from "@/lib/cn";
import { COMMENT_MAX, type ReviewError } from "@/lib/review";

/** A comment of the team's review, as the viewer shows it (its author already named). */
export interface ViewerComment {
  id: string;
  /** The instant it is about; `null`: the whole round. */
  tick: number | null;
  /** Plain text, shown as such. */
  body: string;
  /** "You", the name it is signed with, or "Former member". */
  author: string;
  /** The author's account is erased: the name is said differently. */
  former: boolean;
  /** Written by the signed-in player. */
  mine: boolean;
  edited: boolean;
}

export interface ReviewLabels {
  title: string;
  none: string;
  /** Said for a comment on the whole round, where an instant would be. */
  wholeRound: string;
  edited: string;
  /** `{author}` and `{time}`: a mark's name on the timeline; `{time}` for the player's own. */
  mark: string;
  markMine: string;
  /** `{time}`: the button that goes to a comment's instant. */
  seek: string;
  /** `{time}`: the field's label, the instant the comment will be about. */
  field: string;
  submit: string;
  sent: string;
  legend: string;
  manage: string;
  errors: Record<ReviewError, string>;
}

/**
 * A team's review of the round in its 2D viewer (`ReplayViewer`): the round's comments, in the
 * order they were written; the form to write one at the current instant, for the roles allowed
 * to; else why there is none.
 */
export interface ViewerReview {
  comments: ViewerComment[];
  /** The comment the viewer opens on (`?c=`): at its instant, chosen in the panel. */
  open: string | null;
  /** What the form sends with the comment; `null`: no form. */
  compose: { slug: string; match: string; round: number } | null;
  /** Said instead of the form (the read-only demo, a role that only reads). */
  note: string | null;
  /** Where the round's comments are edited and deleted: the team's match page. */
  manageHref: string | null;
  labels: ReviewLabels;
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

/** A tick's place on the timeline, in % of the round. */
const shareOf = (from: number, to: number, t: number) =>
  Math.min(100, Math.max(0, ((t - from) / (to - from)) * 100));

/**
 * The comments' marks, under the timeline and at its scale: each a button that goes to its
 * instant and chooses it in the panel. They do not move with the playback.
 */
export const CommentMarks = memo(function CommentMarks({
  comments,
  from,
  to,
  chosen,
  onChoose,
  roundTime,
  labels,
}: {
  comments: ViewerComment[];
  from: number;
  to: number;
  chosen: string | null;
  onChoose: (comment: ViewerComment) => void;
  roundTime: (tick: number) => string;
  labels: Pick<ReviewLabels, "mark" | "markMine">;
}) {
  // Along the timeline, in the order of their instants: Tab goes from left to right.
  const marked = comments
    .filter((c) => c.tick !== null)
    .sort((a, b) => (a.tick ?? 0) - (b.tick ?? 0));
  if (marked.length === 0 || to <= from) return null;
  return (
    <div data-comment-marks className="relative h-6">
      {marked.map((c) => {
        const name = fill(c.mine ? labels.markMine : labels.mark, {
          author: c.author,
          time: roundTime(c.tick ?? from),
        });
        return (
          <button
            key={c.id}
            type="button"
            aria-label={name}
            title={name}
            aria-pressed={chosen === c.id}
            aria-describedby={bodyId(c.id)}
            onClick={() => onChoose(c)}
            className="group absolute top-0 grid size-6 -translate-x-1/2 place-items-center rounded-sm text-muted-foreground outline-offset-1 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:text-highlight"
            style={{ left: `${shareOf(from, to, c.tick ?? from)}%` }}
          >
            <MessageSquare
              aria-hidden="true"
              className="size-3.5 group-aria-pressed:fill-highlight-soft"
            />
          </button>
        );
      })}
    </div>
  );
});

const START: InstantCommentState = { error: null, written: 0 };

/** The id of a comment's text in the panel, which its mark on the timeline is described by. */
const bodyId = (id: string) => `viewer-comment-${id}`;

/** The round's comments beside the map, and the form to write one at the current instant. */
export function ReviewPanel({
  review,
  tick,
  roundTime,
  chosen,
  onChoose,
}: {
  review: ViewerReview;
  /** The playback's instant: the one a new comment is about. `null` before the replay is there. */
  tick: number | null;
  roundTime: ((tick: number) => string) | null;
  chosen: string | null;
  onChoose: ((comment: ViewerComment) => void) | null;
}) {
  const { labels } = review;
  const list = useRef<HTMLOListElement>(null);
  // A comment chosen on the timeline comes into view in the panel's list, which alone scrolls:
  // the page stays where it is.
  useEffect(() => {
    const box = list.current;
    if (!chosen || !box) return;
    const item = box.querySelector<HTMLElement>(`[data-comment="${CSS.escape(chosen)}"]`);
    if (!item) return;
    if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight;
    }
  }, [chosen]);
  return (
    <Panel
      title={labels.title}
      aside={<span className="tabular-nums">{review.comments.length}</span>}
      flush
      className="col-span-2 lg:col-span-1"
    >
      {review.comments.length === 0 ? (
        <p className="px-3.5 py-2.5 text-[0.8125rem] text-muted-foreground">{labels.none}</p>
      ) : (
        <CommentList
          ref={list}
          comments={review.comments}
          chosen={chosen}
          onChoose={onChoose}
          roundTime={roundTime}
          labels={labels}
        />
      )}
      {/* Without the replay there is no instant to comment at: the match page's form is there. */}
      {review.compose && tick !== null ? (
        <CommentAtInstant
          target={review.compose}
          tick={tick}
          time={tick !== null && roundTime ? roundTime(tick) : null}
          labels={labels}
        />
      ) : (
        review.note && (
          <p className="border-t border-border px-3.5 py-2.5 text-xs text-muted-foreground">
            {review.note}
          </p>
        )
      )}
      {review.manageHref && review.comments.length > 0 && (
        <p className="border-t border-line-soft px-3.5 py-2 text-xs">
          <Link href={review.manageHref} className="text-link underline underline-offset-3">
            {labels.manage}
          </Link>
        </p>
      )}
    </Panel>
  );
}

/** The round's comments, in the order they were written. Apart from the form, so that it is not
 * drawn again with the playback's instant while it plays. */
const CommentList = memo(function CommentList({
  ref,
  comments,
  chosen,
  onChoose,
  roundTime,
  labels,
}: {
  ref: React.Ref<HTMLOListElement>;
  comments: ViewerComment[];
  chosen: string | null;
  onChoose: ((comment: ViewerComment) => void) | null;
  roundTime: ((tick: number) => string) | null;
  labels: ReviewLabels;
}) {
  return (
    <ol ref={ref} aria-label={labels.title} className="relative max-h-72 overflow-auto">
      {comments.map((c) => {
        const time = c.tick !== null && roundTime ? roundTime(c.tick) : null;
        return (
          <li
            key={c.id}
            data-comment={c.id}
            aria-current={chosen === c.id ? "true" : undefined}
            // Chosen: a rule at its left as well as the tint, not the colour alone.
            className="flex flex-col gap-0.5 border-t border-line-soft px-3.5 py-2 first:border-t-0 aria-[current=true]:bg-highlight-soft aria-[current=true]:shadow-[inset_3px_0_0_var(--highlight)]"
          >
            <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
              <span
                className={cn("font-semibold text-foreground", c.former && "font-normal italic")}
              >
                {c.author}
              </span>
              {c.tick === null ? (
                <span>{labels.wholeRound}</span>
              ) : time && onChoose ? (
                <button
                  type="button"
                  onClick={() => onChoose(c)}
                  aria-label={fill(labels.seek, { time })}
                  className="rounded-sm bg-muted px-1.5 font-mono text-[0.6875rem] text-foreground tabular-nums hover:bg-highlight-soft focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {time}
                </button>
              ) : null}
              {c.edited && <span>{labels.edited}</span>}
            </p>
            <p id={bodyId(c.id)} className="text-[0.8125rem] break-words whitespace-pre-wrap">
              {c.body}
            </p>
          </li>
        );
      })}
    </ol>
  );
});

/**
 * The form to comment at the playback's instant: the instant is the one shown when it is sent.
 * Written, the field empties and the page comes back with the comment; refused, the text stays
 * with the reason under it.
 */
function CommentAtInstant({
  target,
  tick,
  time,
  labels,
}: {
  target: { slug: string; match: string; round: number };
  tick: number;
  time: string | null;
  labels: ReviewLabels;
}) {
  const [state, action, pending] = useActionState(commentAtInstant, START);
  const [text, setText] = useState("");
  const written = useRef(0);
  useEffect(() => {
    if (state.written > written.current) {
      written.current = state.written;
      setText("");
    }
  }, [state.written]);
  const id = useId();
  const error = `${id}-error`;
  return (
    <form action={action} className="flex flex-col gap-2 border-t border-border px-3.5 py-3">
      <HiddenFields values={{ ...target, tick: Math.round(tick) }} />
      <label htmlFor={id} className="text-xs font-medium">
        {fill(labels.field, { time: time ?? "–" })}
      </label>
      <textarea
        id={id}
        name="body"
        required
        maxLength={COMMENT_MAX}
        rows={2}
        value={text}
        onChange={(event) => setText(event.target.value)}
        aria-invalid={state.error ? true : undefined}
        aria-describedby={state.error ? error : undefined}
        className="min-h-14 w-full rounded-md border border-input bg-card px-3 py-2 text-sm aria-invalid:border-destructive"
      />
      {state.error && (
        <p id={error} role="alert" className="flex items-start gap-2 text-sm text-destructive">
          <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {labels.errors[state.error]}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="submit" size="sm" disabled={pending}>
          {labels.submit}
        </Button>
        <p role="status" className="text-xs text-muted-foreground">
          {state.written > 0 && !state.error && !pending ? labels.sent : ""}
        </p>
      </div>
    </form>
  );
}
