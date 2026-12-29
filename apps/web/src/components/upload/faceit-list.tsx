// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, type Ref, useCallback, useEffect, useRef, useState } from "react";
import { followAccount, isOutOfDate } from "@/components/extension/follow-account";
import { useBrowser } from "@/components/extension/use-browser";
import { useExtension } from "@/components/extension/use-extension";
import { type StartState, useStartImport } from "@/components/extension/use-start-import";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import {
  ImportSteps,
  type ImportStepsLabels,
  StartImport,
  type StartImportLabels,
} from "@/components/upload/import-steps";
import { refreshWhenUp } from "@/components/upload/refresh-while";
import type { Locale } from "@/i18n/locale";
import type { FaceitMatches, UploadRefusal } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import type { Browser } from "@/lib/browser";
import { cn } from "@/lib/cn";
import {
  asksAgain,
  type Install,
  listKey,
  START_COUNT,
  safeLink,
  setUp,
  someCame,
  startMessage,
  startWay,
} from "@/lib/extension";
import { mapName, type PluralLabel, pluralLabel, time, weekdayDay } from "@/lib/format";
import { HIT } from "@/lib/hit";
import { formClosed } from "@/lib/upload";

/** The matches shown at once; the others are folded, so the form below stays near. */
const SHOWN = 3;
/** The height of a row: two lines on a phone, and room for a finger. */
const ROWS = "flex flex-col [--row:4rem] sm:[--row:3rem] pointer-coarse:[--row:4rem]";
/** The place of the matches while they are on their way, so the form below does not move when they
 * come: `SHOWN` rows, then the fold's line. A short answer takes its own height: an empty block over
 * the form would say nothing. */
const PLACE = "min-h-[calc(var(--row)*3+2.625rem)]";
const ROW =
  "flex min-h-(--row) items-center justify-between gap-x-3 border-t border-line-soft py-2 first:border-t-0";
/** FACEIT may be slow: past this, it reads as not answering. */
const WAIT_MS = 10_000;

const UNAVAILABLE: FaceitMatches = { faceit: "unavailable", refusal: null, items: [] };

export interface FaceitLabels {
  title: string;
  loading: string;
  noScript: string;
  steps: ImportStepsLabels;
  start: StartImportLabels;
  /** What the links beside the matches are for. */
  links: string;
  /** The extension is linked, and not in this browser. */
  absent: string;
  /** The same, where files can be sent. */
  absentFile: string;
  setUp: string;
  allSteps: string;
  nothing: string;
  /** The same once an import from this page brought them all, before the uploads show them. */
  nothingLeft: string;
  /** The server cannot list the matches, said where the extension is not in this browser. */
  noList: string;
  answers: Record<"off" | "not_found" | "unavailable", string>;
  refusals: Record<string, string>;
  otherRefusal: string;
  openSettings: string;
  retry: string;
  open: string;
  /** With `{date}`. */
  openLabel: string;
  count: PluralLabel;
  more: PluralLabel;
  /** With `{maps}`: a best-of-three some maps of which are here already. */
  mapsLeft: PluralLabel;
}

/**
 * The FACEIT matches to import, once the extension is linked: the button that starts the import, or
 * the steps to start it from the extension's icon when its version does not let the page, or what to
 * do in a browser without the extension; then the matches. Each has a quiet link to its page, but
 * not beside the button: a "Watch demo" there, out of an import, would send nothing here, and the
 * button is the way. Asked from the browser, apart from the page: the API asks FACEIT,
 * which may be slow or down, and neither the page nor its refreshes while a demo is analysed may
 * wait for it. Asked again on coming back to the tab, and when `uploads` changes (a
 * match arrived, an analysis ended). Coming back also renders the page again where the button is: the
 * account signed in, named beside it, and its link may have changed in another tab.
 */
export function FaceitList({
  said,
  install,
  uploadsOff,
  secondary,
  mark,
  uploads,
  locale,
  timeZone,
  labels,
  skeleton,
  stepsSkeleton,
}: {
  /** The refusal the page already gives above, not repeated over a list. */
  said: UploadRefusal | null;
  install: Install;
  /** This server takes no demo files. */
  uploadsOff: boolean;
  /** Its button gives way to the form's: one at most stands out on the page. */
  secondary: boolean;
  /** Of the extension's link to this account: see `startMessage`. */
  mark: string | null;
  /** Names the uploads the page shows, with their states and what refuses new ones. */
  uploads: string;
  locale: Locale;
  timeZone: string;
  labels: FaceitLabels;
  skeleton: ReactNode;
  /** The steps alone, until the extension answered or did not. */
  stepsSkeleton: ReactNode;
}) {
  const router = useRouter();
  const browser = useBrowser();
  const { found } = useExtension();
  const way = browser && setUp(browser, install);
  // The steps wait for the extension's answer: the player who has it must not see them change.
  const unsure = way === null || (way.kind !== "computer" && found === "checking");
  const absent = !unsure && way.kind !== "computer" && found === "absent";
  // Not without the mark, from an older API: the extension would refuse.
  const canStart = typeof found === "object" && found.starts && startMessage(mark) !== null;
  const outOfDate = useCallback(() => isOutOfDate(mark, router), [mark, router]);
  const { state: startState, begin, forget } = useStartImport(mark, outOfDate);
  const startFailed = typeof startState === "object" ? startState : null;
  const [list, setList] = useState<FaceitMatches | null>(null);
  const [loading, setLoading] = useState(true);
  const message = useRef<HTMLDivElement>(null);
  /** The focus was in the panel when the last answer came. */
  const focused = useRef(false);
  /** The last request: an answer to an earlier one is dropped. */
  const asked = useRef(0);
  const askedAt = useRef(0);
  const known = useRef<FaceitMatches["items"] | null>(null);
  /** The player pressed the button on this page. */
  const pressed = useRef(false);
  /** Since then, matches or maps came: how to go on is said. */
  const [moved, setMoved] = useState(false);

  const load = useCallback(async () => {
    asked.current += 1;
    const request = asked.current;
    askedAt.current = Date.now();
    setLoading(true);
    let answer = UNAVAILABLE;
    try {
      const response = await fetch(`${PUBLIC_API_PATH}/faceit/matches`, {
        cache: "no-store",
        signal: AbortSignal.timeout(WAIT_MS),
      });
      // Signed out: the page leads back to signing in.
      if (response.status === 401) return void refreshWhenUp(router);
      if (response.ok) answer = (await response.json()) as FaceitMatches;
    } catch {
      // No answer in time.
    }
    if (request !== asked.current) return;
    setLoading(false);
    focused.current = message.current?.contains(document.activeElement) ?? false;
    // A list already there outlives one failure.
    setList((old) => (answer.faceit === "unavailable" && old?.faceit === "ok" ? old : answer));
    if (answer.faceit === "ok") {
      // Matches or maps left the list: the page shows them in its uploads, and what was said when
      // the import started is old news.
      if (known.current !== null && listKey(known.current) !== listKey(answer.items)) {
        forget();
        setMoved(pressed.current && someCame(known.current, answer.items));
        void refreshWhenUp(router);
      }
      known.current = answer.items;
    }
  }, [router, forget]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `uploads` is what changed, not read
  useEffect(() => {
    void load();
    return () => {
      asked.current += 1;
    };
  }, [load, uploads]);

  // What had the focus may go with an answer (the retry button, a match): the panel takes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `list` is what changed, not read
  useEffect(() => {
    if (focused.current && document.activeElement === document.body) message.current?.focus();
  }, [list]);

  useEffect(() => {
    const onShow = () => {
      if (document.hidden) return;
      if (asksAgain(Date.now() - askedAt.current, pressed.current)) void load();
    };
    document.addEventListener("visibilitychange", onShow);
    // From another window, where FACEIT's page may be, the tab was never hidden.
    window.addEventListener("focus", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [load]);

  useEffect(() => (canStart ? followAccount(router) : undefined), [canStart, router]);

  // Another account, or another link: what came was not theirs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mark` is what changed, not read
  useEffect(() => {
    pressed.current = false;
    setMoved(false);
  }, [mark]);

  // What kept the import from starting is most often the list's to say: it is asked again.
  useEffect(() => {
    if (startFailed) void load();
  }, [startFailed, load]);

  const { button: block, links } = startWay(
    canStart && !unsure && !absent,
    list ?? UNAVAILABLE,
    startFailed?.kind === "failed", // for no reason the page can name
  );

  // The button may go with what the list then says: the focus moves to it.
  useEffect(() => {
    if (pressed.current && !block && document.activeElement === document.body) {
      message.current?.focus();
    }
  }, [block]);

  return (
    <FaceitMatchesPanel
      list={list}
      loading={loading}
      said={said}
      uploadsOff={uploadsOff}
      here={{ browser, unsure, absent, installs: way?.kind === "install" }}
      start={{ button: block, links, state: startState, moved }}
      secondary={secondary}
      locale={locale}
      timeZone={timeZone}
      labels={labels}
      skeleton={skeleton}
      stepsSkeleton={stepsSkeleton}
      box={message}
      onStart={() => {
        pressed.current = true;
        begin();
      }}
      onRetry={() => void load()}
    />
  );
}

/** What the panel shows of an answer, or while there is none (`list` is `null`). */
export function FaceitMatchesPanel({
  list,
  loading,
  said,
  uploadsOff,
  here,
  start,
  secondary,
  locale,
  timeZone,
  labels,
  skeleton,
  stepsSkeleton,
  box,
  onStart,
  onRetry,
}: {
  list: FaceitMatches | null;
  loading: boolean;
  said: UploadRefusal | null;
  uploadsOff: boolean;
  /** The browser, once known: `unsure` until the extension answered or did not, `absent` when it is
   * not in this browser, `installs` when it can be. */
  here: { browser: Browser | null; unsure: boolean; absent: boolean; installs: boolean };
  /** The import started from here, or not (`startWay`); `moved`: matches came since. */
  start: { button: boolean; links: boolean; state: StartState; moved: boolean };
  secondary: boolean;
  locale: Locale;
  timeZone: string;
  labels: FaceitLabels;
  /** What a row shows while it waits. */
  skeleton: ReactNode;
  stepsSkeleton: ReactNode;
  /** Takes the focus when what had it goes. */
  box?: Ref<HTMLDivElement>;
  onStart: () => void;
  onRetry: () => void;
}) {
  const { unsure, absent } = here;
  const { button: block, links, state: startState, moved } = start;
  const startFailed = typeof startState === "object" ? startState : null;
  // Without consent or with the import off, the API does not ask FACEIT: the refusal says it all,
  // and the page knows it already.
  const heldBefore = said === "consent" || said === "off";
  const answer =
    heldBefore && (list ?? UNAVAILABLE).faceit === "unavailable"
      ? { ...UNAVAILABLE, refusal: said }
      : list;
  const { faceit, items, refusal } = answer ?? UNAVAILABLE;
  const count = pluralLabel(labels.count, items.length, locale);
  const listed = faceit === "ok" && items.length > 0;
  const held = refusal === "consent" || refusal === "off";
  // How to import is not said over matches that would be refused now.
  const told = !held && !(refusal && listed);
  /** What to say in place of the steps, when there is no import to start. */
  const unlisted = faceit === "off";
  const next =
    unlisted && unsure
      ? null
      : unlisted && absent
        ? labels.noList
        : faceit !== "ok"
          ? labels.answers[faceit]
          : items.length === 0
            ? moved
              ? labels.nothingLeft
              : labels.nothing
            : null;
  // Where the matches cannot be listed, a player without the extension here has the same way out.
  const steps = told && (listed || (unlisted && (unsure || absent)));
  const refused =
    refusal && (held || refusal !== said)
      ? (labels.refusals[refusal] ?? labels.otherRefusal)
      : null;

  const startProblem = !startFailed
    ? null
    : startFailed.kind === "refusal"
      ? (labels.refusals[startFailed.key] ?? labels.otherRefusal)
      : startFailed.kind === "answer"
        ? labels.answers[startFailed.key]
        : startFailed.kind === "nothing"
          ? labels.nothing
          : labels.start[startFailed.kind];
  /** The form below takes no file now. */
  const closed = uploadsOff || formClosed(said) !== null || formClosed(refusal) !== null;

  const numbers = new Intl.ListFormat(locale, { type: "conjunction" });
  const mapNumbers = (maps: number[]) => numbers.format(maps.map(String));

  const row = (item: (typeof items)[number]) => {
    const date = `${weekdayDay(item.finished_at, locale, timeZone)}, ${time(item.finished_at, locale, timeZone)}`;
    const href = safeLink(item.url, "faceit.com");
    const left = item.maps_left ?? [];
    return (
      <li key={item.faceit_id} className={ROW}>
        <p className="min-w-0 text-sm leading-6">
          <span className="font-semibold tabular-nums">{date}</span>
          {item.map && <span className="text-muted-foreground"> · {mapName(item.map)}</span>}
          {left.length > 0 && (
            <span className="text-muted-foreground">
              {" · "}
              {pluralLabel(labels.mapsLeft, left.length, locale).replace(
                "{maps}",
                mapNumbers(left),
              )}
            </span>
          )}
        </p>
        {href && !unsure && links && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={labels.openLabel.replace("{date}", date)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 text-[0.8125rem] text-muted-foreground underline underline-offset-3 hover:text-foreground",
              HIT,
            )}
          >
            {labels.open}
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        )}
      </li>
    );
  };

  /** Something stands over the matches. */
  const over = refused || (told && next) || steps || block;

  return (
    <>
      <p role="status" className="sr-only [@media(scripting:none)]:hidden">
        {loading && !listed && !held
          ? labels.loading
          : [refused, told && next, listed && count].filter(Boolean).join(" ")}
      </p>
      <Panel
        title={labels.title}
        aside={listed && <span className="tabular-nums">{count}</span>}
        flush
      >
        <div ref={box} tabIndex={-1} className="outline-none">
          {answer === null ? (
            <>
              <div
                aria-hidden="true"
                className="border-b border-line-soft py-3 [@media(scripting:none)]:hidden"
              >
                {stepsSkeleton}
              </div>
              <div className={cn(ROWS, PLACE)}>
                {Array.from({ length: SHOWN }, (_, i) => (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: placeholders never move
                    key={i}
                    aria-hidden="true"
                    className={cn(ROW, "[@media(scripting:none)]:hidden")}
                  >
                    {skeleton}
                  </div>
                ))}
                <noscript className="my-auto py-3">
                  <p className="max-w-prose text-muted-foreground">{labels.noScript}</p>
                </noscript>
              </div>
            </>
          ) : (
            over && (
              <div className="flex flex-col items-start gap-2.5 py-3">
                {refused && (
                  <p className="max-w-prose border-l-[3px] border-l-loss py-1 pl-3">
                    {refused}{" "}
                    {refusal === "consent" && (
                      <Link
                        href="/settings#consent"
                        className="text-link underline underline-offset-3"
                      >
                        {labels.openSettings}
                      </Link>
                    )}
                  </p>
                )}
                {told && next && <p className="max-w-prose text-muted-foreground">{next}</p>}
                {steps && unsure && stepsSkeleton}
                {block && (
                  <StartImport
                    state={startState}
                    resume={moved}
                    variant={secondary ? "outline" : "default"}
                    begin={onStart}
                    more={items.length > START_COUNT}
                    refused={refusal !== null}
                    // Said above already, once the list says it too.
                    problem={
                      startFailed?.kind === "refusal" && startFailed.key === refusal
                        ? null
                        : startProblem
                    }
                    labels={labels.start}
                  />
                )}
                {steps && !unsure && !absent && links && (
                  <>
                    <ImportSteps browser={here.browser} labels={labels.steps} />
                    <p className="max-w-prose text-sm text-muted-foreground">{labels.links}</p>
                  </>
                )}
                {steps && absent && (
                  <>
                    <p className="max-w-prose">
                      {labels.absent} {!closed && labels.absentFile}
                    </p>
                    <Link
                      href="/welcome?play=faceit"
                      className={buttonVariants({ variant: "outline" })}
                    >
                      {here.installs ? labels.setUp : labels.allSteps}
                    </Link>
                  </>
                )}
                {!held && (faceit === "unavailable" || faceit === "not_found") && (
                  <Button
                    type="button"
                    variant="outline"
                    aria-disabled={loading}
                    className="aria-disabled:opacity-50"
                    onClick={() => {
                      if (!loading) onRetry();
                    }}
                  >
                    {labels.retry}
                  </Button>
                )}
              </div>
            )
          )}
          {listed && (
            <div className={cn(ROWS, over && "border-t border-line-soft")}>
              <ul>{items.slice(0, SHOWN).map(row)}</ul>
              {items.length > SHOWN && (
                <details className="border-t border-line-soft">
                  <summary className="-mx-2 cursor-pointer px-2 py-2.5 text-[0.8125rem] font-medium hover:bg-muted">
                    {pluralLabel(labels.more, items.length - SHOWN, locale)}
                  </summary>
                  {/* It may be long: it scrolls by itself, and the form below stays near. */}
                  <ul className="max-h-96 overflow-y-auto border-t border-line-soft">
                    {items.slice(SHOWN).map(row)}
                  </ul>
                </details>
              )}
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
