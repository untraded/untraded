// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { SendTest, type TestLabels } from "@/components/notifications/send-test";
import { usePushSupport } from "@/components/notifications/use-push-support";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { install } from "@/lib/install";
import { NO_OFFER_MEMORY, writeOfferMemory } from "@/lib/notifications";
import {
  type ChangeOutcome,
  enablePush,
  type PushSupport,
  readDevice,
  removeDevice,
  setPush,
  thisDevice,
} from "@/lib/push";

export interface PushLabels {
  title: string;
  off: string;
  on: string;
  onHere: string;
  elsewhere: string;
  nowhere: string;
  enable: string;
  enableFor: string;
  working: string;
  add: string;
  disable: string;
  disableFor: string;
  disableAll: string;
  install: string;
  insecure: string;
  unsupported: string;
  ios: string;
  blocked: string;
  dismissed: string;
  failed: string;
  saveFailed: string;
  offline: string;
  devices: string;
  here: string;
  remove: string;
  test: TestLabels;
  /** A test that left for the other devices only. */
  testElsewhere: string;
}

interface Device {
  id: string;
  name: string;
  detail: string;
  removeLabel: string;
}

/** What keeps this browser from being added, explained under the switch. */
const HURDLES = ["insecure", "unsupported", "ios", "blocked"] as const satisfies PushSupport[];

type Problem = "dismissed" | "failed" | "saveFailed" | "offline";

const problemOf = (outcome: ChangeOutcome): Problem | null =>
  outcome === "saved" ? null : outcome === "offline" ? "offline" : "saveFailed";

/**
 * The app notifications: one switch for the account, and the devices that receive them. "Turn on"
 * subscribes this browser too; "Turn off" stops every device and keeps the list. What this browser
 * can do is known in the browser only: until then the button waits, disabled.
 *
 * Most changes take away the button that made them: the title then takes the focus, and a screen
 * reader says it with the new state.
 */
export function PushSetting({
  publicKey,
  enabled,
  primary,
  locale,
  devices,
  labels,
}: {
  publicKey: string;
  enabled: boolean;
  /** No channel is on yet: turning this one on is the panel's yellow action. */
  primary: boolean;
  locale: string;
  devices: Device[];
  labels: PushLabels;
}) {
  const router = useRouter();
  const support = usePushSupport();
  // This browser's id among the devices: `undefined` until it is known.
  const [here, setHere] = useState<string | null | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The change itself is not a transition (`lib/push.ts`), only the new state it brings back.
  const [changing, setChanging] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = changing || refreshing;
  // Subscribing takes a while the first time: the button says it is on its way.
  const [adding, setAdding] = useState(false);
  const working = busy && adding;
  // How many times this browser was added: an earlier test's answer spoke of the devices before it.
  const [added, setAdded] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const changed = useRef(false);

  useEffect(() => {
    let current = true;
    void thisDevice(devices, publicKey).then((id) => {
      if (current) setHere(id);
    });
    return () => {
      current = false;
    };
  }, [devices, publicKey]);
  // Once the new state is on screen, not before.
  useEffect(() => {
    if (busy || !changed.current) return;
    changed.current = false;
    // Unless the player moved on to something else meanwhile.
    if (document.activeElement === document.body) heading.current?.focus();
  }, [busy]);

  const run = async (change: () => Promise<Problem | null>, adds = false) => {
    setAdding(adds);
    setChanging(true);
    setProblem(null);
    const found = await change();
    changed.current = found === null;
    setProblem(found);
    setChanging(false);
    // The list and the switch are the server's. Not when it may be out of reach: Next.js would
    // load the whole page again, and the player would lose the message.
    if (found === null || found === "saveFailed") startRefresh(() => router.refresh());
  };

  const enable = () =>
    run(async () => {
      const outcome = await enablePush(publicKey, locale);
      if (outcome === "on") {
        setHere(readDevice());
        setAdded((times) => times + 1);
        writeOfferMemory(NO_OFFER_MEMORY);
      }
      if (outcome === "refused") return "saveFailed";
      // Refused for good: the row explains it, from the browser's own answer.
      return outcome === "on" || outcome === "denied" ? null : outcome;
    }, true);
  const turnOff = async () => {
    const failed = problemOf(await setPush(false, locale));
    // The player said no here: the report does not ask them again.
    if (!failed) writeOfferMemory({ until: null, never: true });
    return failed;
  };
  const remove = (id: string) =>
    run(async () => {
      // Without a device left, nothing can arrive: the switch goes off with the last one. It goes
      // first, so that a failure leaves the device in the list.
      const failed = enabled && devices.length === 1 ? await turnOff() : null;
      return failed ?? problemOf(await removeDevice(id));
    });

  const status = !enabled
    ? labels.off
    : here === undefined
      ? labels.on
      : here
        ? labels.onHere
        : devices.length > 0
          ? labels.elsewhere
          : labels.nowhere;
  const elsewhere = { ...labels.test.results, sent: labels.testElsewhere };
  const hurdle = HURDLES.find((known) => known === support) ?? null;
  return (
    <div className="flex flex-col gap-2.5 border-t border-line-soft px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="min-w-0">
          <h3
            ref={heading}
            tabIndex={-1}
            aria-describedby={hurdle ? "push-state push-hurdle" : "push-state"}
            className="text-sm font-semibold outline-none"
          >
            {labels.title}
          </h3>
          <p id="push-state" className="text-[0.8125rem] text-muted-foreground">
            {status}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* This device first: it is what the player came for. */}
          {!(enabled && here !== null) && !hurdle && (
            <Button
              variant={primary ? "default" : "outline"}
              disabled={busy || support === "unknown"}
              focusableWhenDisabled
              aria-label={enabled || working ? undefined : labels.enableFor}
              onClick={enable}
              className="aria-disabled:opacity-50"
            >
              {working ? labels.working : enabled ? labels.add : labels.enable}
            </Button>
          )}
          {enabled && (
            <Button
              variant={here === null ? "ghost" : "outline"}
              disabled={busy}
              focusableWhenDisabled
              aria-label={devices.length > 1 ? undefined : labels.disableFor}
              onClick={() => run(turnOff)}
              className="aria-disabled:opacity-50"
            >
              {devices.length > 1 ? labels.disableAll : labels.disable}
            </Button>
          )}
          {hurdle === "ios" && (
            <Button variant={primary ? "default" : "outline"} onClick={() => void install()}>
              {labels.install}
            </Button>
          )}
        </div>
      </div>
      {hurdle && (
        <p
          id="push-hurdle"
          className={cn(
            "max-w-prose text-[0.8125rem]",
            // Blocked, the player can act on it, and nothing will come here until they do.
            hurdle === "blocked" ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {labels[hurdle]}
        </p>
      )}
      {problem && (
        <p role="alert" className="max-w-prose text-sm text-destructive">
          {labels[problem]}
        </p>
      )}
      {/* Before the list, next to what was just turned on. Stays when the test finds the last device
          gone: the answer says so. */}
      {enabled && (
        <SendTest
          key={added}
          channel="push"
          // Sent, but not here: without it, the player waits for it on this screen.
          labels={here === null ? { ...labels.test, results: elsewhere } : labels.test}
        />
      )}
      {devices.length > 0 && (
        <ul aria-label={labels.devices} className="flex flex-col rounded-md border border-border">
          {devices.map((device) => (
            <li
              key={device.id}
              className="flex items-center justify-between gap-3 border-t border-line-soft px-3 py-2 first:border-t-0"
            >
              <div className="min-w-0 text-[0.8125rem]">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium">
                  {device.name}
                  {device.id === here && (
                    <span className="rounded border border-border px-1.5 py-px text-xs">
                      {labels.here}
                    </span>
                  )}
                </p>
                <p className="text-muted-foreground">{device.detail}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                focusableWhenDisabled
                aria-label={device.removeLabel}
                onClick={() => remove(device.id)}
                className="aria-disabled:opacity-50"
              >
                {labels.remove}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
