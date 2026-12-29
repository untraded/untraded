// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A word explained where it is used, and a metric's name that opens its formula. The explanation is
// a native popover: it opens by click, touch or keyboard, closes with Escape or a click outside,
// and works without the page's scripts.
import { CircleQuestionMark, X } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Fragment, type ReactNode, useId } from "react";
import { cn } from "@/lib/cn";
import { holdUnits } from "@/lib/punctuation";
import { explained, leftToExplain, TERM_FORMULA, type Term } from "@/lib/terms";

/** Room for a question mark after a word, as part of the word: it then never stands alone on a line
 * (`TermHint` takes none of its own). */
const ROOM = "pr-[1.625rem]";
/** Words of a sentence that open an explanation. */
const WORDS =
  "cursor-help text-left underline decoration-muted-foreground decoration-dotted underline-offset-3 hover:decoration-solid";

/** What a word means, behind a small question mark right after it. The word leaves its room. */
function TermHint({ term }: { term: Term }) {
  const id = useId();
  return (
    <>
      <Ask id={id} term={term} />
      <Explanation id={id} term={term} />
    </>
  );
}

async function Ask({ id, term }: { id: string; term: Term }) {
  const t = await getTranslations("terms");
  const ask = t("ask", { term: t(`names.${term}`) });
  return (
    <button
      type="button"
      popoverTarget={id}
      aria-label={ask}
      title={ask}
      className="relative -my-1 -ml-6 inline-grid size-6 cursor-help place-items-center align-middle text-muted-foreground hover:text-foreground"
    >
      <CircleQuestionMark aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** The sentence under a finding's title, the first use of each term it holds underlined with dots: a
 * click on the word explains it. What the title says and this sentence does not explain comes at its
 * end, behind a question mark. */
export function Explained({ text, title }: { text: string; title: string }) {
  const id = useId();
  const pieces = explained(text);
  const [left] = leftToExplain(title, text);
  return (
    <>
      {pieces.map((piece, i) =>
        piece.term ? (
          <button
            key={piece.term}
            type="button"
            popoverTarget={`${id}${piece.term}`}
            className={WORDS}
          >
            {piece.text}
          </button>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence never move
          <Fragment key={i}>{piece.text}</Fragment>
        ),
      )}
      {left && (
        <>
          <span className={ROOM} />
          <TermHint term={left} />
        </>
      )}
      {/* After the sentence, which stays whole for what reads the page's text. */}
      {pieces.map(({ term }) => term && <Explanation key={term} id={`${id}${term}`} term={term} />)}
    </>
  );
}

/** A short line under a title that stands alone (`children`), then what the title's first term means,
 * behind a question mark. */
export function TitleHint({ title, children }: { title: string; children: ReactNode }) {
  const [term] = leftToExplain(title, "");
  return term ? (
    <>
      <span className={ROOM}>{children}</span>
      <TermHint term={term} />
    </>
  ) : (
    children
  );
}

/**
 * The popover itself. It stands in a sentence: spans only, and the page's own text
 * size. A browser that does not know popovers would show it in the text: there it stays hidden, and
 * the formula says it.
 */
async function Popover({ id, name, children }: { id: string; name: string; children: ReactNode }) {
  const t = await getTranslations("terms");
  return (
    <span
      id={id}
      popover="auto"
      role="note"
      aria-label={name}
      className="m-auto h-fit w-[min(24rem,calc(100vw-2rem))] border border-foreground bg-background p-4 text-left font-sans text-base leading-snug font-normal tracking-normal text-foreground max-sm:mb-4 supports-[not_(selector(:popover-open))]:hidden backdrop:bg-black/40"
    >
      <span className="flex items-start justify-between gap-4">
        <span className="text-lg leading-tight font-semibold">{name}</span>
        <button
          type="button"
          popoverTarget={id}
          popoverTargetAction="hide"
          aria-label={t("close")}
          className="-mt-1.5 -mr-1.5 grid size-9 shrink-0 cursor-pointer place-items-center text-muted-foreground hover:text-foreground"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </span>
      {children}
    </span>
  );
}

/** What a term means, and the way to its formula. */
async function Explanation({ id, term }: { id: string; term: Term }) {
  const t = await getTranslations("terms");
  const formula = TERM_FORMULA[term];
  return (
    <Popover id={id} name={t(`names.${term}`)}>
      <span className="mt-1.5 block text-pretty">{t(`text.${term}`)}</span>
      {formula && (
        <Link
          href={`/formulas/${formula}`}
          // `HIT`, with its space above taken back.
          className="mt-1.5 -mb-1.5 inline-block py-1.5 text-link underline underline-offset-3 pointer-coarse:mt-0 pointer-coarse:-mb-3 pointer-coarse:py-3"
        >
          {t("formula")}
        </Link>
      )}
    </Popover>
  );
}

/** Words underlined with dots, as a term is: a click says what is behind them (`title`, `text`). */
export function Told({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <>
      <button type="button" popoverTarget={id} className={WORDS}>
        {children}
      </button>
      <Popover id={id} name={title}>
        <span className="mt-1.5 block text-pretty">{text}</span>
      </Popover>
    </>
  );
}

/** A metric's name, a link to its formula, underlined with dots wherever a figure is shown; with
 * `term`, what it means behind a question mark. */
export async function MetricLink({
  id,
  name,
  short,
  term,
}: {
  id: string;
  name: string;
  /** What is written, where the name has no room. */
  short?: string;
  term?: Term | null;
}) {
  const t = await getTranslations("formulas");
  const open = t("open", { name });
  return (
    <>
      <Link
        href={`/formulas/${id}`}
        title={open}
        className={cn(
          "underline decoration-dotted decoration-1 underline-offset-4 hover:decoration-solid",
          term && ROOM,
        )}
      >
        <span className="sr-only">{open}</span>
        <span aria-hidden="true">{holdUnits(short ?? name)}</span>
      </Link>
      {term && <TermHint term={term} />}
    </>
  );
}
