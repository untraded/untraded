// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Bell, BellRing } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { usePushSupport } from "@/components/notifications/use-push-support";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { install } from "@/lib/install";
import {
  laterFrom,
  type OfferMemory,
  offerIsDue,
  readOfferMemory,
  writeOfferMemory,
} from "@/lib/notifications";
import { type EnableOutcome, enablePush } from "@/lib/push";

export interface OfferLabels {
  title: string;
  lead: string;
  enable: string;
  working: string;
  discord: string;
  install: string;
  ios: string;
  later: string;
  never: string;
  done: string;
  doneLead: string;
  settings: string;
  blocked: string;
  dismissed: string;
  failed: string;
  refused: string;
  offline: string;
}

/**
 * The offer to receive the next report, under the priorities: the app's notification first, else
 * (a browser that cannot, or refuses) Discord. Hidden for 30 days by "Later", for good by "No
 * thanks", in this browser. Nothing until the browser is known.
 *
 * It carries `data-notify-offer`, by which the shell hides the phone's install strip: one offer at
 * a time. The mark stays once the offer is closed, so that the strip does not take its place on
 * the same page.
 */
export function NotificationsOffer({
  offer,
  publicKey,
  discordHref,
  locale,
  leading,
  labels,
}: {
  /** No channel is on or was ever set up (`offersNotifications`). */
  offer: boolean;
  /** Null when the instance sends no app notification. */
  publicKey: string | null;
  /** Null when the instance links no Discord account. */
  discordHref: string | null;
  locale: string;
  /** Its button is the page's primary action: the report has no rounds to watch. */
  leading: boolean;
  labels: OfferLabels;
}) {
  const router = useRouter();
  const support = usePushSupport();
  const [due, setDue] = useState(false);
  const [closed, setClosed] = useState(false);
  const [outcome, setOutcome] = useState<EnableOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const done = useRef<HTMLParagraphElement>(null);
  const refused = useRef<HTMLParagraphElement>(null);

  useEffect(() => setDue(offerIsDue(readOfferMemory(), Date.now())), []);
  // The button that had the focus is gone: what took its place gets it, and is read out.
  useEffect(() => {
    // Unless the player moved on to something else meanwhile.
    if (document.activeElement !== document.body) return;
    if (outcome === "on") done.current?.focus();
    if (outcome === "denied") refused.current?.focus();
  }, [outcome]);

  if (closed) return <span data-notify-offer hidden />;
  const box =
    "flex gap-3 rounded-lg border border-border bg-card px-3.5 py-3 sm:gap-3.5 sm:px-5 sm:py-4";
  if (outcome === "on") {
    return (
      <section data-notify-offer aria-labelledby="notify-offer" className={box}>
        <BellRing aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-win" />
        <div>
          <p
            id="notify-offer"
            ref={done}
            tabIndex={-1}
            className="leading-snug font-semibold outline-none"
          >
            {labels.done}
          </p>
          <p className="text-sm text-muted-foreground">
            {labels.doneLead}{" "}
            <Link
              href="/settings#notifications"
              className="text-link underline decoration-1 underline-offset-3 hover:decoration-2"
            >
              {labels.settings}
            </Link>
          </p>
        </div>
      </section>
    );
  }
  const push = !publicKey
    ? null
    : support === "ready"
      ? "enable"
      : support === "ios"
        ? "install"
        : null;
  // Once the player tried, the card stays to say what happened, even without a way left.
  if (!offer || !due || support === "unknown" || !(push || discordHref || outcome)) return null;

  const close = (memory: OfferMemory) => {
    writeOfferMemory(memory);
    setClosed(true);
    document.getElementById("content")?.focus({ preventScroll: true });
  };
  const enable = async () => {
    if (!publicKey) return;
    setBusy(true);
    setOutcome(null);
    const found = await enablePush(publicKey, locale);
    setBusy(false);
    setOutcome(found);
    // The settings, if already visited, show the new state.
    if (found === "on") router.refresh();
  };
  const problem = outcome === "denied" ? labels.blocked : outcome ? labels[outcome] : null;
  // On an iPhone, linking Discord takes one step where the notifications take the app: it leads.
  const discordFirst = discordHref !== null && push !== "enable";
  const primary = leading ? "default" : "outline";
  return (
    <section data-notify-offer aria-labelledby="notify-offer" className={box}>
      <Bell aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="notify-offer" className="leading-snug font-semibold text-pretty">
            {labels.title}
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            {labels.lead}
            {push === "install" && ` ${labels.ios}`}
          </p>
        </div>
        {problem && (
          <p
            ref={refused}
            tabIndex={-1}
            role={outcome === "denied" ? undefined : "alert"}
            className="max-w-prose text-sm text-destructive outline-none"
          >
            {problem}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {push === "enable" && (
              <Button
                variant={primary}
                disabled={busy}
                focusableWhenDisabled
                onClick={enable}
                className="aria-disabled:opacity-50"
              >
                {busy ? labels.working : labels.enable}
              </Button>
            )}
            {discordHref && (
              <a
                href={discordHref}
                className={cn(buttonVariants({ variant: discordFirst ? primary : "outline" }))}
              >
                {labels.discord}
              </a>
            )}
            {push === "install" && (
              <Button variant={discordFirst ? "outline" : primary} onClick={() => void install()}>
                {labels.install}
              </Button>
            )}
          </div>
          <div className="flex items-center max-sm:-ml-3.5">
            <Button
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => close(laterFrom(Date.now()))}
            >
              {labels.later}
            </Button>
            <Button
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => close({ until: null, never: true })}
            >
              {labels.never}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
