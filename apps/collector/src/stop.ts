// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { constants } from "node:os";
import type { BotHolder } from "./bot-holder.js";
import type { BotTokens } from "./bot-token.js";

/**
 * What `run` does when it is told to stop: it leaves at once, unless Steam is being asked for a new
 * refresh token or one is being written (losing it would lose the bot). A second signal does not
 * wait. Docker kills after `stop_grace_period` (compose.yaml; 10 seconds without it).
 */
export function stopper(
  tokens: Pick<BotTokens, "settled">,
  held: Pick<BotHolder, "endRound" | "closed">,
  exit: (code: number) => void = process.exit,
): (signal: "SIGINT" | "SIGTERM") => Promise<void> {
  let stopping = false;
  return async (signal) => {
    const code = 128 + constants.signals[signal];
    if (stopping) return exit(code);
    stopping = true;
    try {
      await tokens.settled();
      // Lets a session that was just opened reach its holder.
      await new Promise((done) => setImmediate(done));
      // Closing waits for an answer later than `renewToken` itself waited for, and its writing.
      held.endRound(false);
      await held.closed();
      await tokens.settled();
    } finally {
      exit(code);
    }
  };
}
