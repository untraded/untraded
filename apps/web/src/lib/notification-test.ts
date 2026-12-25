// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The test message a player sends themselves from the settings (`POST /me/notifications/test`):
 * the instance's worker sends it, as it alone holds the keys, so the answer is asked for until it
 * comes. It says why nothing arrives where a report would stay silent.
 */

export type TestChannel = "push" | "discord";

/** The worker's answers (`notification_test.outcome`), as the API gives them. */
const OUTCOMES = ["sent", "no_device", "unreachable", "unavailable", "failed", "expired"] as const;

/** How a test went: the worker's answer; or, before it was asked, `waiting` (another test has not
 * been answered yet), `limited` (too many in an hour), `off` (the channel was turned off
 * elsewhere), `offline` (the site does not answer). */
export type TestResult = (typeof OUTCOMES)[number] | "waiting" | "limited" | "off" | "offline";

const API = "/api/me/notifications/test";
const STEP_MS = 10_000;
const EVERY_MS = 1_500;
/** A little longer than the API lets a test wait (`TEST_SECONDS`): it says when one expired. */
const GIVE_UP_MS = 130_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function ask(url: string, init?: RequestInit): Promise<Response | null> {
  try {
    return await fetch(url, { cache: "no-store", ...init, signal: AbortSignal.timeout(STEP_MS) });
  } catch {
    return null;
  }
}

const REFUSALS: Record<string, TestResult> = {
  test_waiting: "waiting",
  rate_limited: "limited",
  channel_off: "off",
  push_unavailable: "unavailable",
  discord_unavailable: "unavailable",
};

async function refusal(answer: Response): Promise<TestResult> {
  const body = (await answer.json().catch(() => null)) as { detail?: unknown } | null;
  return (typeof body?.detail === "string" && REFUSALS[body.detail]) || "failed";
}

/** Sends a test on the channel and waits for its outcome, while `wanted()` (the page is still
 * there). One missed answer is not the end: the test is on its way, the next one tells. */
export async function sendTest(
  channel: TestChannel,
  wanted: () => boolean = () => true,
): Promise<TestResult> {
  const asked = await ask(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ channel }),
  });
  if (!asked) return "offline";
  if (!asked.ok) return refusal(asked);
  const { id } = ((await asked.json().catch(() => null)) ?? {}) as { id?: string };
  if (!id) return "failed";
  const until = Date.now() + GIVE_UP_MS;
  let answered = true;
  while (wanted() && Date.now() < until) {
    await pause(EVERY_MS);
    const answer = await ask(`${API}/${encodeURIComponent(id)}`);
    answered = answer?.ok ?? false;
    if (!answer?.ok) continue;
    const body = (await answer.json().catch(() => null)) as { outcome?: unknown } | null;
    const outcome = OUTCOMES.find((known) => known === body?.outcome);
    if (outcome) return outcome;
  }
  return answered ? "expired" : "offline";
}
