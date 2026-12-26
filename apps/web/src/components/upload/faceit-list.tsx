// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useBrowser } from "@/components/extension/use-browser";
import { useExtension } from "@/components/extension/use-extension";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { ImportSteps, type ImportStepsLabels } from "@/components/upload/import-steps";
import type { Locale } from "@/i18n/locale";
import type { FaceitMatches, UploadRefusal } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { type Install, safeLink, setUp } from "@/lib/extension";
import { mapName, type PluralLabel, pluralLabel, time, weekdayDay } from "@/lib/format";
import { formClosed } from "@/lib/upload";

/** The matches shown at once; the others are folded, so the form below stays near. */
const SHOWN = 5;
/** FACEIT may be slow: past this, it reads as not answering. */
const WAIT_MS = 10_000;
/** Coming back to the tab asks FACEIT again, but not more often than this. */
const AGAIN_MS = 30_000;

const UNAVAILABLE: FaceitMatches = { faceit: "unavailable", refusal: null, items: [] };

export interface FaceitLabels {
  title: string;
  loading: string;
  steps: ImportStepsLabels;
  /** What the links beside the matches are for. */
  links: string;
  /** The extension is linked, and not in this browser. */
  absent: string;
  /** The same, where files can be sent. */
  absentFile: string;
  setUp: string;
  allSteps: string;
  nothing: string;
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
 * The FACEIT matches to import, once the extension is linked: how to start the import, or what to
 * do in a browser without the extension, then the matches, each with a quiet link to its page. Asked from the browser, apart from the page: the API asks FACEIT,
 * which may be slow or down, and neither the page nor its refreshes while a demo is analysed may
 * wait for it. Asked again on coming back to the tab, and when `uploads` changes (a
 * match arrived, an analysis ended).
 */
export function FaceitList({
  said,
  install,
  uploadsOff,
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
  const [list, setList] = useState<FaceitMatches | null>(null);
  const [loading, setLoading] = useState(true);
  const message = useRef<HTMLDivElement>(null);
  /** The last request: an answer to an earlier one is dropped. */
  const asked = useRef(0);
  const askedAt = useRef(0);
  const known = useRef<string | null>(null);

  const load = useCallback(
    async (retry = false) => {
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
        if (response.status === 401) return router.refresh();
        if (response.ok) answer = (await response.json()) as FaceitMatches;
      } catch {
        // No answer in time.
      }
      if (request !== asked.current) return;
      setLoading(false);
      // A list already there outlives one failure.
      setList((old) => (answer.faceit === "unavailable" && old?.faceit === "ok" ? old : answer));
      if (answer.faceit === "ok") {
        const ids = answer.items.map((item) => item.faceit_id).join();
        // Matches left the list: the page shows them in its uploads.
        if (known.current !== null && known.current !== ids) router.refresh();
        known.current = ids;
      }
      // The retry button may go: the focus moves to what came instead.
      if (retry && answer.faceit !== "unavailable") message.current?.focus();
    },
    [router],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `uploads` is what changed, not read
  useEffect(() => {
    void load();
    return () => {
      asked.current += 1;
    };
  }, [load, uploads]);

  useEffect(() => {
    const onShow = () => {
      if (!document.hidden && Date.now() - askedAt.current > AGAIN_MS) void load();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [load]);

  const { faceit, items, refusal } = list ?? UNAVAILABLE;
  const count = pluralLabel(labels.count, items.length, locale);
  const listed = faceit === "ok" && items.length > 0;
  // Without consent or with the import off, the API does not ask FACEIT: the refusal says it all.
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
            ? labels.nothing
            : null;
  // Where the matches cannot be listed, a player without the extension here has the same way out.
  const steps = told && (listed || (unlisted && (unsure || absent)));
  const refused =
    refusal && (held || refusal !== said)
      ? (labels.refusals[refusal] ?? labels.otherRefusal)
      : null;

  /** The form below takes no file now. */
  const closed = uploadsOff || formClosed(said) !== null || formClosed(refusal) !== null;

  const numbers = new Intl.ListFormat(locale, { type: "conjunction" });
  const mapNumbers = (maps: number[]) => numbers.format(maps.map(String));

  const row = (item: (typeof items)[number]) => {
    const date = `${weekdayDay(item.finished_at, locale, timeZone)}, ${time(item.finished_at, locale, timeZone)}`;
    const href = safeLink(item.url, "faceit.com");
    const left = item.maps_left ?? [];
    return (
      <li
        key={item.faceit_id}
        className="flex items-center justify-between gap-x-3 border-t border-line-soft px-3.5 py-2"
      >
        <p className="min-w-0 text-sm">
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
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={labels.openLabel.replace("{date}", date)}
            className="inline-flex min-h-6 shrink-0 items-center gap-1 text-[0.8125rem] text-muted-foreground underline-offset-3 hover:text-foreground hover:underline"
          >
            {labels.open}
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        )}
      </li>
    );
  };

  return (
    <>
      <p role="status" className="sr-only">
        {loading && !listed
          ? labels.loading
          : [refused, told && next, listed && count].filter(Boolean).join(" ")}
      </p>
      {list === null ? (
        skeleton
      ) : (
        <Panel
          title={labels.title}
          aside={listed && <span className="tabular-nums">{count}</span>}
          flush
        >
          <div
            ref={message}
            tabIndex={-1}
            className="flex flex-col items-start gap-2.5 px-3.5 py-3 outline-none empty:hidden"
          >
            {refused && (
              <p className="max-w-prose rounded-md border border-l-[3px] border-border border-l-loss bg-background px-3 py-2 text-sm">
                {refused}{" "}
                {refusal === "consent" && (
                  <Link href="/settings#consent" className="text-link underline underline-offset-3">
                    {labels.openSettings}
                  </Link>
                )}
              </p>
            )}
            {told && next && <p className="max-w-prose text-sm text-muted-foreground">{next}</p>}
            {steps && unsure && stepsSkeleton}
            {steps && !unsure && !absent && (
              <>
                <ImportSteps browser={browser} labels={labels.steps} />
                <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{labels.links}</p>
              </>
            )}
            {steps && absent && (
              <>
                <p className="max-w-prose text-sm">
                  {labels.absent} {!closed && labels.absentFile}
                </p>
                <Link
                  href="/welcome?play=faceit"
                  className={buttonVariants({ variant: "outline" })}
                >
                  {way?.kind === "install" ? labels.setUp : labels.allSteps}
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
                  if (!loading) void load(true);
                }}
              >
                {labels.retry}
              </Button>
            )}
          </div>
          {listed && (
            <>
              <ul>{items.slice(0, SHOWN).map(row)}</ul>
              {items.length > SHOWN && (
                <details className="border-t border-line-soft">
                  <summary className="cursor-pointer px-3.5 py-2.5 text-[0.8125rem] font-medium hover:bg-muted">
                    {pluralLabel(labels.more, items.length - SHOWN, locale)}
                  </summary>
                  {/* It may be long: it scrolls by itself, and the form below stays near. */}
                  <ul className="max-h-96 overflow-y-auto">{items.slice(SHOWN).map(row)}</ul>
                </details>
              )}
            </>
          )}
        </Panel>
      )}
    </>
  );
}
