// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check, Copy, ExternalLink, Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type SubmitEvent, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { Button, buttonVariants } from "@/components/ui/button";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { extensionMessage, type LinkError, linkError, readToken } from "@/lib/extension";

/** When the page asks whether the extension is there: its script may start after the page. */
const HELLO_MS = [0, 300, 1000, 2000];
/** Past this, no answer means no extension in this browser. */
const ABSENT_MS = 2500;
/** How long the extension has to say it took the token. */
const LINKED_MS = 3000;

export interface ExtensionLabels {
  browser: string;
  checking: string;
  found: string;
  /** With `{version}`. */
  foundVersion: string;
  absent: string;
  noInstall: string;
  reload: string;
  installFirefox: string;
  installChrome: string;
  newTab: string;
  account: string;
  off: string;
  notLinked: string;
  justLinked: string;
  link: string;
  getCode: string;
  relink: string;
  relinkAsk: string;
  relinkYes: string;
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
  codeHint: string;
  address: string;
  code: string;
  copyAddress: string;
  copyCode: string;
  copied: string;
  showCode: string;
  hideCode: string;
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

/**
 * Linking the FACEIT extension to the account: whether it is in this browser (it answers the
 * page's `untraded:hello`), then the account's link. Linking asks the API for a new token and
 * hands it to the extension through this window, to this origin only, and only when the extension
 * is there. The token lives in this component's state alone: leaving the page loses it, and no
 * live region reads it out.
 */
export function ExtensionLink({
  enabled,
  linked: wasLinked,
  status: before,
  install,
  labels,
}: {
  enabled: boolean;
  linked: boolean;
  /** Linked since when and last used, already worded. */
  status: string;
  install: { firefox: string | null; chrome: string | null };
  labels: ExtensionLabels;
}) {
  const router = useRouter();
  const [found, setFound] = useState<"checking" | "absent" | { version: string | null }>(
    "checking",
  );
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  /** The code to copy: an error later leaves it, as it still works. */
  const [code, setCode] = useState<{ token: string; by: By } | null>(null);
  /** What linking or unlinking here changed since the page was rendered. */
  const [changed, setChanged] = useState<boolean | null>(null);
  const linked = changed ?? wasLinked;
  const status = changed === null ? before : changed ? labels.justLinked : labels.notLinked;
  /** Counts the outcomes, so that a confirmation starts closed again after each. */
  const [turn, setTurn] = useState(0);
  /** Read after a wait, when the extension may have been found meanwhile. */
  const present = useRef(false);
  const onLinked = useRef<(() => void) | null>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const working = phase.kind === "working";
  const here = typeof found === "object";

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const said = extensionMessage(event, { origin: window.location.origin, window });
      if (said?.type === "untraded:extension") {
        present.current = true;
        // The same answer again changes nothing.
        setFound((f) =>
          typeof f === "object" && f.version === said.version ? f : { version: said.version },
        );
      }
      if (said?.type === "untraded:linked") onLinked.current?.();
    };
    const hello = () => window.postMessage({ type: "untraded:hello" }, window.location.origin);
    // Back from installing it in another tab.
    const onShow = () => {
      if (!document.hidden) hello();
    };
    window.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", onShow);
    const timers = HELLO_MS.map((ms) => window.setTimeout(hello, ms));
    timers.push(
      window.setTimeout(() => setFound((f) => (f === "checking" ? "absent" : f)), ABSENT_MS),
    );
    return () => {
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", onShow);
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, []);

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
        onLinked.current = null;
        resolve(taken);
      };
      const timer = window.setTimeout(() => end(false), LINKED_MS);
      onLinked.current = () => end(true);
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
    setChanged(true);
    settle({ kind: "linked", by }, by === "extension");
  }

  async function unlink() {
    if (working) return;
    setPhase({ kind: "working" });
    const answer = await call("DELETE");
    if ("error" in answer) return settle({ kind: "error", error: answer.error });
    setCode(null);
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
  const shops = [
    { href: install.firefox, label: labels.installFirefox },
    { href: install.chrome, label: labels.installChrome },
  ].flatMap(({ href, label }) => (href ? [{ href, label }] : []));
  const row =
    "flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3";

  return (
    <>
      {enabled && (
        <div className={row}>
          <div className="min-w-0 flex-1 basis-64">
            <h3 className="text-sm font-semibold">{labels.browser}</h3>
            <p aria-live="polite" className="text-[0.8125rem] text-muted-foreground">
              {found === "checking"
                ? labels.checking
                : found === "absent"
                  ? shops.length > 0
                    ? labels.absent
                    : labels.noInstall
                  : found.version
                    ? labels.foundVersion.replace("{version}", found.version)
                    : labels.found}
            </p>
          </div>
          {found === "absent" && (
            <div className="flex flex-wrap gap-2">
              {shops.map((shop) => (
                <a
                  key={shop.label}
                  href={shop.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn(buttonVariants({ variant: linked ? "outline" : "default" }))}
                >
                  {shop.label}
                  <ExternalLink data-icon="inline-end" aria-hidden="true" />
                  <span className="sr-only">{labels.newTab}</span>
                </a>
              ))}
              {/* Not while a code is shown: reloading would lose it. */}
              {!code && (
                <Button type="button" variant="outline" onClick={() => window.location.reload()}>
                  {labels.reload}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      <div className={row}>
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="text-sm font-semibold">{labels.account}</h3>
          <p className="text-[0.8125rem] text-muted-foreground">{status}</p>
          {!enabled && <p className="text-[0.8125rem] text-muted-foreground">{labels.off}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {enabled &&
            (linked ? (
              <form key={`link-${turn}`} onSubmit={confirmed(link)}>
                <ConfirmSubmit
                  label={here ? labels.relink : labels.getCode}
                  question={labels.relinkAsk}
                  confirm={labels.relinkYes}
                  cancel={labels.cancel}
                />
              </form>
            ) : (
              <Button
                type="button"
                variant={here ? "default" : "outline"}
                disabled={working}
                onClick={() => void link()}
              >
                {here ? labels.link : labels.getCode}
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
              />
              <CopyField
                label={labels.code}
                key={code.token}
                value={code.token}
                copy={labels.copyCode}
                copied={labels.copied}
                secret={{ show: labels.showCode, hide: labels.hideCode }}
              />
            </div>
          </details>
        </div>
      )}
    </>
  );
}

/** A value to copy into the extension, selected whole when the browser gives no clipboard. A
 * `secret` one stays hidden until asked for (a stream, a shared screen); copying works either way. */
function CopyField({
  label,
  value,
  copy,
  copied,
  secret,
}: {
  label: string;
  value: string;
  copy: string;
  copied: string;
  secret?: { show: string; hide: string };
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [done, setDone] = useState(false);
  const [hidden, setHidden] = useState(secret !== undefined);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[0.8125rem] font-medium">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={input}
          id={id}
          readOnly
          value={hidden ? "•".repeat(24) : value}
          autoComplete="off"
          spellCheck={false}
          translate="no"
          onFocus={(event) => event.currentTarget.select()}
          onCopy={(event) => {
            // The value itself, whatever shows.
            event.preventDefault();
            event.clipboardData.setData("text/plain", value);
          }}
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-card px-2.5 font-mono text-[0.8125rem]"
        />
        {secret && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={hidden ? secret.show : secret.hide}
            title={hidden ? secret.show : secret.hide}
            onClick={() => setHidden(!hidden)}
          >
            {hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={copy}
          title={copy}
          onClick={() => {
            const select = () => {
              // Shown first: the dots are of no use to copy.
              flushSync(() => setHidden(false));
              input.current?.select();
            };
            // No clipboard outside a secure context (a server on plain http).
            if (!navigator.clipboard) return select();
            navigator.clipboard.writeText(value).then(() => setDone(true), select);
          }}
        >
          {done ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
        <span aria-live="polite" className="sr-only">
          {done ? copied : ""}
        </span>
      </div>
    </div>
  );
}
