// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The room of what a round's replay brings a moment after the page, so that nothing moves when it
// comes. Hidden from assistive technologies; for the page and its skeleton alike. Marked
// `data-waiting`: without JavaScript nothing will come, and the page takes them away.
import { PANEL_HEAD } from "@/components/ui/panel";
import { cn } from "@/lib/cn";

const BAR =
  "inline-block h-[0.75em] max-w-full animate-pulse bg-muted align-middle motion-reduce:animate-none";

const count = (rows: number) => Array.from({ length: rows }, (_, i) => `row-${i}`);

/** Room for the longest answers: the model under the words does not move when they come. */
export const WORDS_ROOM = {
  /** On a phone, the button of the moment is not under them but in the row of the proofs. */
  proof: "mt-1.5 min-h-[8.375rem] md:mt-2 md:min-h-32 md:@6xl:mt-4",
  moment: "mt-2 min-h-42 md:min-h-32 md:@6xl:mt-4",
  round: "mt-2 min-h-13 md:@6xl:mt-4",
};
/** The answer's lines. */
export const SENTENCE = ["w-full", "w-11/12", "w-3/4"];

/** Lines of text on their way, as tall as the text around them. `widths`: one class a line. */
export function LinesWaiting({ widths }: { widths: readonly string[] }) {
  return widths.map((width) => (
    <span key={width} data-waiting="" aria-hidden="true" className="block">
      <span className={cn(BAR, width)} />
    </span>
  ));
}

/** Rows of a list on their way; `className` gives them the real ones' height and rule. */
export function RowsWaiting({ rows, className }: { rows: number; className: string }) {
  return (
    <div data-waiting="" aria-hidden="true">
      {count(rows).map((key) => (
        <div key={key} className={cn("flex items-center border-line-soft text-sm", className)}>
          <span className={cn(BAR, "w-full")} />
        </div>
      ))}
    </div>
  );
}

/** What happened in the round: about as many actions as a round has. */
export const EventsWaiting = () => (
  <div className="border-t border-border">
    <RowsWaiting rows={9} className="min-h-11 border-b border-border px-1.5" />
  </div>
);

/** The two teams, five players each. */
export const TeamsWaiting = () => (
  <div className="grid gap-x-8 gap-y-6 @3xl:grid-cols-2">
    {count(2).map((key) => (
      <div key={key}>
        <div className={PANEL_HEAD} />
        <RowsWaiting rows={5} className="min-h-9 border-b px-1.5" />
      </div>
    ))}
  </div>
);

/** Who moved the chances. */
export const CreditsWaiting = () => (
  <div className="grid gap-x-8 @3xl:grid-cols-2">
    {count(2).map((key) => (
      <RowsWaiting
        key={key}
        rows={4}
        className="min-h-10 border-b px-1.5 pointer-coarse:min-h-11"
      />
    ))}
  </div>
);
