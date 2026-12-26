// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, type SubmitEvent, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { CopyField } from "@/components/extension/copy-field";
import { ImportWays, type ImportWaysLabels } from "@/components/extension/import-ways";
import { SendLink, type SendLinkLabels } from "@/components/extension/send-link";
import { useBrowser } from "@/components/extension/use-browser";
import { useExtension } from "@/components/extension/use-extension";
import { Button, buttonVariants } from "@/components/ui/button";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import {
  extensionMessage,
  type Install,
  isExtensionSite,
  isMissing,
  type LinkError,
  linkError,
  linksByHand,
  readToken,
  reloadsOnReturn,
  SHOP_NAMES,
  setUp,
} from "@/lib/extension";
import { SEND_FILES } from "@/lib/upload";

/** How long the extension has to say it took the token. */
const LINKED_MS = 3000;
/** How long the extension has to answer a player who comes back from installing it. */
const BACK_MS = 1000;

export interface ExtensionLabels {
  browser: string;
  checking: string;
  found: string;
  /** With `{version}`. */
  foundVersion: string;
  absent: string;
  absentUsed: string;
  /** On a site the extension was not told of. */
  absentSite: string;
  byHand: string;
  byHandLead: string;
  reload: string;
  /** With `{browser}`. */
  installFor: string;
  /** The same, for a browser that is not this one. */
  installOther: string;
  newTab: string;
  account: string;
  off: string;
  notLinked: string;
  /** What linking undoes, where the extension may be linked to another account. */
  linkHint: string;
  justLinked: string;
  codeWaiting: string;
  link: string;
  getCode: string;
  relink: string;
  relinkAsk: string;
  relinkYes: string;
  /** The same where a code is asked for: it only links once pasted. */
  codeAsk: string;
  codeYes: string;
  unlink: string;
  unlinkAsk: string;
  unlinkYes: string;
  cancel: string;
  working: string;
  linkedNow: string;
  codeReady: string;
  notTaken: string;
  unlinked: string;
  seeMatches: string;
  otherBrowser: string;
  codeFold: string;
  codeFoldHint: string;
  codeHint: string;
  address: string;
  code: string;
  copyAddress: string;
  copyCode: string;
  copied: string;
  copyByHand: string;
  showCode: string;
  hideCode: string;
  ways: ImportWaysLabels;
  computer: SendLinkLabels;
  errors: Record<LinkError, string>;
}

type By = "extension" | "code" | "silent";

type Phase =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "unlinked" }
  /** `by`: the extension took the token; none to hand it to; it was there but kept quiet. */
  | { kind: "linked"; by: By }
  | { kind: "error"; error: LinkError };

type Answer = { body: unknown } | { error: LinkError };

async function call(method: "POST" | "DELETE"): Promise<Answer> {
  try {
    const response = await fetch(`${PUBLIC_API_PATH}/extension/token`, {
      method,
      cache: "no-store",
    });
    const body: unknown = await response.json().catch(() => null);
    return response.ok ? { body } : { error: linkError(response.status, body) };
  } catch {
    return { error: "network" };
  }
}

/** Whether the extension used the link at least once; `false` when the server does not say. */
async function wasLinkUsed(): Promise<boolean> {
  try {
    const response = await fetch(`${PUBLIC_API_PATH}/extension`, { cache: "no-store" });
    if (!response.ok) return false;
    const state = (await response.json()) as { last_used_at?: unknown };
    return typeof state.last_used_at === "string";
  } catch {
    return false;
  }
}

/**
 * Bringing one's FACEIT matches in, from the browser the page is in. With the extension there (it
 * answers the page's `untraded:hello`), linking it to the account. Without it: installing it where
 * this browser has a link for it, or else what works right now, and nothing to install that does
 * not exist. A code to link by hand is folded: it installs nothing. But on a site the extension was
 * not told of, that is the way: the page cannot see it before, so it is said openly.
 *
 * Linking asks the API for a new token and hands it to the extension through this window, to this
 * origin only, and only when the extension is there. The token lives in this component's state
 * alone: leaving the page loses it, and no live region reads it out.
 */
export function ExtensionLink({
  enabled,
  linked: wasLinked,
  used: wasUsed,
  status: before,
  install,
  uploadsOff,
  intro,
  privacy,
  skeleton,
  alone,
  labels,
}: {
  enabled: boolean;
  linked: boolean;
  /** The linked extension asked for something at least once: it is installed somewhere. */
  used: boolean;
  /** Linked since when and last used, already worded. */
  status: string;
  install: Install;
  /** This server takes no demo files. */
  uploadsOff: boolean;
  /** What the extension does, for whom may have it here. */
  intro: ReactNode;
  /** What linking makes the server do. */
  privacy: string;
  /** Until the browser is known. */
  skeleton: ReactNode;
  /** Nothing else to lose on the page: it may reload by itself. */
  alone: boolean;
  labels: ExtensionLabels;
}) {
  const router = useRouter();
  const browser = useBrowser();
  const { found, present } = useExtension();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  /** The code to copy: an error later leaves it, as it still works. */
  const [code, setCode] = useState<{ token: string; by: By } | null>(null);
  /** What linking or unlinking here changed since the page was rendered. */
  const [changed, setChanged] = useState<boolean | null>(null);
  const linked = changed ?? wasLinked;
  /** The extension used the link since the page was rendered. */
  const [seen, setSeen] = useState(false);
  const used = seen || (changed === null && wasUsed);
  const status =
    changed === null
      ? before
      : !changed
        ? labels.notLinked
        : seen || code?.by === "extension"
          ? labels.justLinked
          : labels.codeWaiting;
  /** Counts the outcomes, so that a confirmation starts closed again after each. */
  const [turn, setTurn] = useState(0);
  const message = useRef<HTMLParagraphElement>(null);
  /** When the player left for the shop by an install button. */
  const leftAt = useRef<number | null>(null);
  const working = phase.kind === "working";
  const here = typeof found === "object";
  const way = browser && setUp(browser, install);
  const missing = isMissing(found, way);
  // The server does not know the browser, and renders nothing that depends on this.
  const knownSite = browser !== null && isExtensionSite(window.location.origin);
  const byHand = missing && linksByHand(way, knownSite);
  const onComputer = way?.kind === "computer" && !here;

  // Back from the shop: see `reloadsOnReturn`. A code shown or a call under way drops the wait.
  const busy = code !== null || working;
  useEffect(() => {
    let timer = 0;
    const onBack = () => {
      if (document.hidden || leftAt.current === null) return;
      const now = Date.now();
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const facts = {
          leftAt: leftAt.current,
          now,
          answered: present.current,
          busy,
          alone: alone && knownSite,
        };
        if (document.hidden || !reloadsOnReturn(facts)) return;
        leftAt.current = null;
        window.location.reload();
      }, BACK_MS);
    };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
      window.clearTimeout(timer);
    };
  }, [busy, alone, knownSite, present]);

  // A code is used in the extension, away from this page: on coming back, ask whether it was. The
  // code is then of no use any more. Not when the extension took the link itself: the code shown
  // is for another browser.
  const waits = enabled && linked && !used && !working && code?.by !== "extension";
  useEffect(() => {
    if (!waits) return;
    let asking = false;
    let over = false;
    const onBack = async () => {
      if (document.hidden || asking) return;
      asking = true;
      const usedNow = await wasLinkUsed();
      asking = false;
      if (over || !usedNow) return;
      setSeen(true);
      setCode(null);
      setPhase({ kind: "linked", by: "extension" });
      router.refresh();
    };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("focus", onBack);
    return () => {
      over = true;
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("focus", onBack);
    };
  }, [waits, router]);

  // The page streams in, so the browser looked for `#extension` before this panel was there.
  useEffect(() => {
    if (window.location.hash === "#extension") {
      message.current?.closest("#extension")?.scrollIntoView();
    }
  }, []);

  /** Hands the token to the extension; whether it said it took it. */
  function hand(token: string): Promise<boolean> {
    return new Promise((resolve) => {
      const end = (taken: boolean) => {
        window.clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(taken);
      };
      const onMessage = (event: MessageEvent) => {
        const said = extensionMessage(event, { origin: window.location.origin, window });
        if (said?.type === "untraded:linked") end(true);
      };
      const timer = window.setTimeout(() => end(false), LINKED_MS);
      window.addEventListener("message", onMessage);
      window.postMessage({ type: "untraded:link", token }, window.location.origin);
    });
  }

  function settle(next: Phase, refresh = false) {
    // Rendered first: the focus goes to what happened, as the button just used may be gone.
    flushSync(() => {
      setPhase(next);
      setTurn((n) => n + 1);
    });
    message.current?.focus();
    // The other pages know too. Never with a code to copy: a page that fails to refresh would lose
    // it. Nor with the import off: the refreshed page would drop this panel.
    if (refresh && enabled) router.refresh();
  }

  async function link() {
    if (working) return;
    setPhase({ kind: "working" });
    const answer = await call("POST");
    if ("error" in answer) return settle({ kind: "error", error: answer.error });
    const token = readToken(answer.body);
    if (!token) return settle({ kind: "error", error: "unknown" });
    const by = !present.current ? "code" : (await hand(token)) ? "extension" : "silent";
    setCode({ token, by });
    setSeen(false);
    setChanged(true);
    settle({ kind: "linked", by }, by === "extension");
  }

  async function unlink() {
    if (working) return;
    setPhase({ kind: "working" });
    const answer = await call("DELETE");
    if ("error" in answer) return settle({ kind: "error", error: answer.error });
    setCode(null);
    setSeen(false);
    setChanged(false);
    settle({ kind: "unlinked" }, true);
  }

  const confirmed = (action: () => Promise<void>) => (event: SubmitEvent) => {
    event.preventDefault();
    void action();
  };
  const outcome = { extension: labels.linkedNow, code: labels.codeReady, silent: labels.notTaken };
  const said =
    phase.kind === "working"
      ? labels.working
      : phase.kind === "unlinked"
        ? labels.unlinked
        : phase.kind === "error"
          ? labels.errors[phase.error]
          : phase.kind === "linked"
            ? outcome[phase.by]
            : null;
  const bad = phase.kind === "error" || (phase.kind === "linked" && phase.by === "silent");
  const relink = (label: string, question = labels.relinkAsk, yes = labels.relinkYes) => (
    <form key={`link-${turn}`} onSubmit={confirmed(link)}>
      <ConfirmSubmit label={label} question={question} confirm={yes} cancel={labels.cancel} />
    </form>
  );
  const getCode = linked ? (
    relink(labels.getCode, labels.codeAsk, labels.codeYes)
  ) : (
    <Button type="button" variant="outline" disabled={working} onClick={() => void link()}>
      {labels.getCode}
    </Button>
  );
  const row =
    "flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3 first:border-t-0";

  return (
    <>
      {!enabled ? (
        intro
      ) : !browser ? (
        skeleton
      ) : onComputer ? (
        <div className="px-3.5 py-3">
          <SendLink labels={labels.computer} />
        </div>
      ) : missing && way?.kind === "elsewhere" ? (
        <ImportWays
          browser={browser.name}
          shops={way.shops}
          used={used}
          uploadHref={uploadsOff ? null : SEND_FILES}
          labels={labels.ways}
        />
      ) : (
        <>
          {intro}
          <div className={row}>
            <div className="min-w-0 flex-1 basis-64">
              <h3 className="text-sm font-semibold">{labels.browser}</h3>
              <p aria-live="polite" className="text-[0.8125rem] text-muted-foreground">
                {here
                  ? found.version
                    ? labels.foundVersion.replace("{version}", found.version)
                    : labels.found
                  : missing
                    ? used
                      ? labels.absentUsed
                      : byHand
                        ? labels.absentSite
                        : labels.absent
                    : labels.checking}
              </p>
            </div>
            {missing && way?.kind === "install" && (
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={install[way.shop] ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    leftAt.current = Date.now();
                  }}
                  className={buttonVariants({ variant: used ? "outline" : "default" })}
                >
                  {labels.installFor.replace("{browser}", browser.name ?? SHOP_NAMES[way.shop])}
                  <ExternalLink data-icon="inline-end" aria-hidden="true" />
                  <span className="sr-only"> {labels.newTab}</span>
                </a>
                {/* Not while a code is shown: reloading would lose it. Nor where it would not show
                    the extension either. */}
                {!code && knownSite && (
                  <Button type="button" variant="outline" onClick={() => window.location.reload()}>
                    {labels.reload}
                  </Button>
                )}
                {way.other && (
                  <a
                    href={install[way.other] ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="basis-full text-[0.8125rem] text-link underline underline-offset-3 hover:decoration-2"
                  >
                    {labels.installOther.replaceAll("{browser}", SHOP_NAMES[way.other])}
                    <span className="sr-only"> {labels.newTab}</span>
                  </a>
                )}
              </div>
            )}
          </div>
        </>
      )}
      {(linked || here || !enabled) && (
        <div className={row}>
          <div className="min-w-0 flex-1 basis-64">
            <h3 className="text-sm font-semibold">{labels.account}</h3>
            <p className="text-[0.8125rem] text-muted-foreground">{status}</p>
            {enabled && here && !linked && (
              <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
                {labels.linkHint}
              </p>
            )}
            {!enabled && <p className="text-[0.8125rem] text-muted-foreground">{labels.off}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {enabled && linked && (here || used) && !code && (
              <Link href="/upload#faceit" className={buttonVariants({ variant: "outline" })}>
                {labels.seeMatches}
              </Link>
            )}
            {enabled &&
              here &&
              (linked ? (
                relink(labels.relink)
              ) : (
                <Button type="button" disabled={working} onClick={() => void link()}>
                  {labels.link}
                </Button>
              ))}
            {linked && (
              <form key={`unlink-${turn}`} onSubmit={confirmed(unlink)}>
                <ConfirmSubmit
                  label={labels.unlink}
                  question={labels.unlinkAsk}
                  confirm={labels.unlinkYes}
                  cancel={labels.cancel}
                />
              </form>
            )}
          </div>
        </div>
      )}
      {enabled && byHand && !code && (
        <section className="flex flex-col items-start gap-2.5 border-t border-line-soft px-3.5 py-3">
          <h3 className="text-sm font-semibold">{labels.byHand}</h3>
          <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{labels.byHandLead}</p>
          {way?.kind === "elsewhere" && (
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{privacy}</p>
          )}
          <div className="w-full max-w-md">
            <CopyField
              label={labels.address}
              value={window.location.origin}
              copy={labels.copyAddress}
              copied={labels.copied}
              byHand={labels.copyByHand}
            />
          </div>
          {getCode}
        </section>
      )}
      {enabled && missing && !byHand && !onComputer && (
        <details className="border-t border-line-soft">
          <summary className="cursor-pointer px-3.5 py-2.5 text-[0.8125rem] font-medium hover:bg-muted">
            {labels.codeFold}
          </summary>
          <div className="flex flex-col items-start gap-2.5 px-3.5 pt-1 pb-3">
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
              {labels.codeFoldHint}
            </p>
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{privacy}</p>
            {getCode}
          </div>
        </details>
      )}
      {/* Always there, so that a change in it is read out; the token stays outside it. */}
      <div className={cn(said && "px-3.5 pb-3")}>
        <p
          ref={message}
          tabIndex={-1}
          aria-live="polite"
          className={cn(
            "text-sm outline-none",
            said &&
              !working &&
              "rounded-md border border-l-[3px] border-border bg-background px-3 py-2",
            said && !working && (bad ? "border-l-loss" : "border-l-win"),
          )}
        >
          {said}
        </p>
      </div>
      {code && (
        <div className="flex flex-col items-start gap-3 px-3.5 pb-3">
          {code.by === "extension" && (
            <Link href="/upload#faceit" className={buttonVariants()}>
              {labels.seeMatches}
            </Link>
          )}
          <details
            // A new token opens or closes it afresh.
            key={code.token}
            open={code.by !== "extension"}
            className="group w-full rounded-md border border-border"
          >
            <summary className="cursor-pointer rounded-md px-3 py-2 text-sm font-medium group-open:rounded-b-none hover:bg-muted">
              {code.by === "extension" ? labels.otherBrowser : labels.code}
            </summary>
            <div className="flex flex-col gap-3 border-t border-line-soft p-3">
              <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
                {labels.codeHint}
              </p>
              <CopyField
                label={labels.address}
                value={window.location.origin}
                copy={labels.copyAddress}
                copied={labels.copied}
                byHand={labels.copyByHand}
              />
              <CopyField
                label={labels.code}
                key={code.token}
                value={code.token}
                copy={labels.copyCode}
                copied={labels.copied}
                byHand={labels.copyByHand}
                secret={{ show: labels.showCode, hide: labels.hideCode }}
              />
            </div>
          </details>
        </div>
      )}
    </>
  );
}
