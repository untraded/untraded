// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * This browser's side of the app notifications (Web Push): whether it can receive them, turning
 * them on (its permission, its subscription, given to the API) and off. The account's side (the
 * switch, the devices) is `lib/notifications.ts`; the messages arrive in `lib/service-worker.ts`.
 *
 * The API answers a subscription with the device's id, never with its address: the id is kept in
 * this browser (`untraded_push_device`), to tell "this device" in the account's list. Signing out
 * takes the device off the account (`forgetDevice`, `signOut` in `app/actions.ts`): a shared computer never shows the reports of
 * the player who left.
 *
 * None of this runs inside a React transition: the browser's question can stay unanswered for as
 * long as the player likes, and the site's links would wait with it.
 */

import { isIos } from "@/lib/install";

/**
 * What this browser can do: `unknown` on the server and before hydration; `ios`, an iPhone or iPad
 * where the site is not installed (Safari gives notifications to installed apps only); `insecure`,
 * a site not served over HTTPS, where no browser gives them; `blocked`, the player (or the browser)
 * refused them for this site.
 */
export type PushSupport = "unknown" | "insecure" | "unsupported" | "ios" | "blocked" | "ready";

export interface PushFacts {
  /** The page came over HTTPS, or from this very machine. */
  secure: boolean;
  /** Service workers, push and notifications are all there. */
  capable: boolean;
  ios: boolean;
  /** The page runs as the installed app. */
  standalone: boolean;
  permission: NotificationPermission | null;
}

export function pushSupport(facts: PushFacts): PushSupport {
  if (!facts.secure) return "insecure";
  if (facts.ios && !facts.standalone) return "ios";
  if (!facts.capable) return "unsupported";
  return facts.permission === "denied" ? "blocked" : "ready";
}

/** The VAPID public key as `PushManager.subscribe` takes it: base64url, decoded. */
export function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

/** Whether a subscription was made with this key: with another one, nothing would reach it. */
export function madeWith(used: ArrayBuffer | null | undefined, key: Uint8Array): boolean {
  if (!used || used.byteLength !== key.length) return false;
  const bytes = new Uint8Array(used);
  return key.every((byte, i) => byte === bytes[i]);
}

/** How turning the notifications on went: `on`; `denied`, refused for good; `dismissed`, the
 * browser's question closed without an answer; `failed`, the browser could not subscribe; `refused`,
 * the API said no; `offline`, it did not answer. */
export type EnableOutcome = "on" | "denied" | "dismissed" | "failed" | "refused" | "offline";

/** How a change went: `refused`, the API said no; `offline`, it did not answer. */
export type ChangeOutcome = "saved" | "refused" | "offline";

// --- The browser's side -------------------------------------------------------------------------

const DEVICE_KEY = "untraded_push_device";
const API = "/api/me/notifications";
/** No step (the worker starting, the push service, the API) leaves a button waiting for longer. */
const STEP_MS = 15_000;
/** But the push service: a browser that never used it signs up first, which took Chrome from 5 to
 * 34 seconds. */
const SUBSCRIBE_MS = 60_000;

function within<T>(ms: number, step: Promise<T>): Promise<T> {
  return Promise.race([
    step,
    new Promise<never>((_, reject) => {
      window.setTimeout(() => reject(new Error("no answer")), ms);
    }),
  ]);
}

/** Registers the service worker (again: the browser keeps one). `updateViaCache: "none"` makes the
 * browser fetch it afresh at every check, so a new deployment's worker takes over at the next
 * visit. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
}

export function readPushSupport(): PushSupport {
  const capable =
    "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  return pushSupport({
    secure: window.isSecureContext,
    capable,
    ios: isIos(navigator.userAgent, navigator.platform, navigator.maxTouchPoints),
    standalone:
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
    permission: capable ? Notification.permission : null,
  });
}

/** Called back when the support may have changed: the player comes back from the browser's
 * settings, where they allowed (or blocked) the notifications. */
export function subscribePushSupport(listener: () => void): () => void {
  window.addEventListener("focus", listener);
  return () => window.removeEventListener("focus", listener);
}

/** The device this browser is on the account, as the API named it. */
export function readDevice(): string | null {
  try {
    return window.localStorage.getItem(DEVICE_KEY);
  } catch {
    return null;
  }
}

function writeDevice(id: string | null) {
  try {
    if (id) window.localStorage.setItem(DEVICE_KEY, id);
    else window.localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Storage blocked: this device is then listed like any other.
  }
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** The id of this browser among the account's devices, `null` when it receives nothing: never
 * subscribed, unsubscribed since, subscribed for another account, or with a key the instance no
 * longer has. */
export async function thisDevice(
  devices: readonly { id: string }[],
  publicKey: string,
): Promise<string | null> {
  const id = readDevice();
  if (!id || !devices.some((device) => device.id === id)) return null;
  try {
    const subscription = await currentSubscription();
    if (!subscription) return null;
    const used = subscription.options.applicationServerKey;
    // A browser that does not tell the key gets the benefit of the doubt.
    return !used || madeWith(used, decodeKey(publicKey)) ? id : null;
  } catch {
    return null;
  }
}

/** A write to the API through the site's relay; its answer, or `null` when it failed. The browser
 * sends it itself, not a server action: the API names the device from its `User-Agent`. */
async function send(path: string, method: string, body?: unknown): Promise<Response | null> {
  try {
    return await fetch(`${API}${path}`, {
      method,
      signal: AbortSignal.timeout(STEP_MS),
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    return null;
  }
}

/** The switch of the app notifications, with the language of the messages. */
export async function setPush(on: boolean, locale: string): Promise<ChangeOutcome> {
  const answer = await send("", "PUT", { push: on, locale });
  if (!answer) return "offline";
  return answer.ok ? "saved" : "refused";
}

async function subscribe(key: Uint8Array<ArrayBuffer>) {
  await within(STEP_MS, registerServiceWorker());
  const registration = await within(STEP_MS, navigator.serviceWorker.ready);
  const kept = await registration.pushManager.getSubscription();
  if (kept && madeWith(kept.options.applicationServerKey, key)) {
    return { subscription: kept, fresh: false };
  }
  // Made with a key the instance no longer has: the browser takes a new one only without it.
  if (kept) await within(STEP_MS, kept.unsubscribe());
  const subscription = await within(
    SUBSCRIBE_MS,
    registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }),
  );
  return { subscription, fresh: true };
}

/**
 * Turns the app notifications on from this browser: its permission first (it must be asked within
 * the click), its subscription, given to the API, then the account's switch.
 */
export async function enablePush(publicKey: string, locale: string): Promise<EnableOutcome> {
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return permission === "denied" ? "denied" : "dismissed";
    const { subscription, fresh } = await subscribe(decodeKey(publicKey));
    const answer = await send("/push", "POST", subscription.toJSON());
    if (!answer?.ok) {
      if (fresh) await within(STEP_MS, subscription.unsubscribe());
      return answer ? "refused" : "offline";
    }
    const { id } = (await answer.json()) as { id: string };
    const before = readDevice();
    writeDevice(id);
    // The browser had another subscription, now dead: its line leaves the list.
    if (before && before !== id) await send(`/push/${encodeURIComponent(before)}`, "DELETE");
    const switched = await setPush(true, locale);
    return switched === "saved" ? "on" : switched;
  } catch {
    return navigator.onLine === false ? "offline" : "failed";
  }
}

/** This browser stops receiving: its subscription goes, and the notifications still on display. */
async function silence(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    for (const shown of (await registration?.getNotifications()) ?? []) shown.close();
    await (await registration?.pushManager.getSubscription())?.unsubscribe();
  } catch {
    // The API no longer knows the device: nothing is sent to it.
  }
}

/** Takes a device off the account; this very browser also drops its subscription. */
export async function removeDevice(id: string): Promise<ChangeOutcome> {
  const answer = await send(`/push/${encodeURIComponent(id)}`, "DELETE");
  if (!answer) return "offline";
  // Already gone (removed from another tab, or by its push service): the same to the player.
  if (!answer.ok && answer.status !== 404) return "refused";
  if (id === readDevice()) {
    writeDevice(null);
    await within(STEP_MS, silence()).catch(() => {});
  }
  return "saved";
}

/**
 * Signing out: this browser stops receiving the player's reports, and shows none it already
 * received. Returns the device for the server to take off the account with the sign-out itself, so
 * that nothing is waited for here: either end is enough to stop the messages.
 */
export function forgetDevice(): string | null {
  const id = readDevice();
  writeDevice(null);
  if ("serviceWorker" in navigator) void silence();
  return id;
}

/** The service worker asks whether this tab shows a page now: `answerWorker` below. */
export const SHOWS = "shows";

/** The answer to the service worker, which knows only the address a tab was opened on: whether it
 * shows the report of the notification the player clicked. */
export function answerWorker(event: MessageEvent, address: { origin: string; pathname: string }) {
  if (event.data?.kind !== SHOWS) return;
  event.ports[0]?.postMessage(event.data.page === address.origin + address.pathname);
}
