// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The collector (`pnpm start <command>`): follows players' Valve matches and queues their demos for the worker.
//
//   run [--once]   collect every COLLECTOR_INTERVAL_SECONDS (default 3600); a player who just
//                  gave their codes is collected within about half a minute
//   login          logs the bot in with its password, asking for Steam Guard, and keeps its new
//                  refresh token in place of the former one
//   add-source     follows a player: --steam-id, --name, --share-code; the authentication
//                  code is asked on the terminal (or PLAYER_AUTH_CODE)
//                  --text-version V [--corpus] records their consent at the same time
//   consent        records a player's consent: --steam-id, --text-version, --corpus (box 2);
//                  --withdraw withdraws it, pauses their source and leaves their teams
//   sources        lists the followed players (never their authentication code)
//   update-source  --share-code to restart the chain there, --auth-code to type a new code
//   pause-source, resume-source (refused for a player who withdrew their consent)
//   remove-source  --yes: stops following the player and deletes their authentication code
//                  (their matches and their access to the site stay)
//
// The source commands take --source <id>, or --steam-id when the player has a single source.
//
// Environment: UNTRADED_DATABASE_URL, UNTRADED_SECRET_KEY, STEAM_WEB_API_KEY, BOT_ACCOUNT_NAME,
// BOT_PASSWORD (login only), BOT_REFRESH_TOKEN (used unless the kept token was issued later),
// COLLECTOR_DATA_DIR, COLLECTOR_INTERVAL_SECONDS, MAX_MATCHES_PER_RUN (20), MAX_MATCHES_IN_FLIGHT
// (5: a player's matches between recorded and parsed; the rest of their chain waits for the next
// rounds), COLLECTOR_CATCH_UP_SECONDS (300: the time between rounds while a chain has more
// waiting).

import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { BotHolder } from "./bot-holder.js";
import { BotTokens, logInByHand, openForService } from "./bot-token.js";
import { collect, type Deps, type Limits, NewStarts, type Progress } from "./collect.js";
import { connectionString, PgStore } from "./db.js";
import { openBotSession } from "./gc.js";
import { secretKey } from "./secrets.js";
import { nextShareCode } from "./share-codes.js";
import { formatSources, sourceRef } from "./sources.js";
import { stopper } from "./stop.js";

/** Between two looks at the database for a player who just gave their codes. */
const NEW_START_POLL_MS = 30_000;
/** How far new players are hurried: at most 10 rounds an hour beyond the usual ones. */
const NEW_START_LIMITS = { retryMs: 5 * 60_000, perSource: 4, rounds: 10 };
/** After a 429 of the Steam Web API: no request before this long. */
const RATE_LIMIT_PAUSE_MS = 15 * 60_000;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

const statePath = () => join(process.env.COLLECTOR_DATA_DIR ?? "data", ".state.json");

const botTokens = () =>
  new BotTokens({ path: statePath(), fromEnv: process.env.BOT_REFRESH_TOKEN });

const botAccount = () => ({
  accountName: requireEnv("BOT_ACCOUNT_NAME"),
  password: process.env.BOT_PASSWORD ?? "",
});

/**
 * Collects once, every source or only the `hurried` ones; returns whether one of them stopped at a
 * limit with more of its chain left (`more`), and whether Steam asked for fewer requests (`limited`).
 */
async function round(
  store: PgStore,
  limits: Limits,
  held: BotHolder,
  progress: Progress,
  /** Players who just gave their codes, between two rounds of everyone; `keep` when the bot's
   * session is held for the next one. */
  hurried?: { only: ReadonlySet<string>; keep: boolean },
): Promise<{ more: boolean; limited: boolean }> {
  const apiKey = requireEnv("STEAM_WEB_API_KEY");
  const deps: Deps = {
    store,
    nextShareCode: (params) => nextShareCode({ apiKey, ...params }),
    gc: () => held.gc(),
    gcOpen: () => held.isOpen,
    sleep,
    log: (message) => console.log(message),
  };
  let more = false;
  let limited = false;
  try {
    for (const report of await collect(deps, limits, hurried?.only, progress)) {
      more ||= report.more === true;
      limited ||= report.limited === true;
      const error = report.error ? `, ${report.error}` : "";
      const full = report.full ? ", waiting for its matches on their way" : "";
      console.log(`${report.source}: ${report.recorded} new match(es)${full}${error}`);
    }
  } finally {
    // Kept only for the next catch-up round; a round that throws starts afresh.
    held.endRound(!limited && (more || hurried?.keep === true));
  }
  return { more, limited };
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      once: { type: "boolean", default: false },
      "steam-id": { type: "string" },
      name: { type: "string" },
      "share-code": { type: "string" },
      source: { type: "string" },
      "auth-code": { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      "text-version": { type: "string" },
      corpus: { type: "boolean", default: false },
      withdraw: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];

  if (command === "login") {
    await logInByHand(botTokens(), botAccount(), openBotSession);
    console.log(`logged in; refresh token kept in ${statePath()}`);
    return;
  }

  const pool = new pg.Pool({
    connectionString: connectionString(process.env.UNTRADED_DATABASE_URL),
  });
  const store = new PgStore(pool, secretKey(process.env.UNTRADED_SECRET_KEY));
  try {
    if (command === "add-source") {
      const steamId = values["steam-id"];
      const shareCode = values["share-code"];
      if (!steamId || !shareCode) throw new Error("add-source needs --steam-id and --share-code");
      const authCode = process.env.PLAYER_AUTH_CODE ?? (await ask("Authentication code: "));
      const id = await store.addSource({
        steamId,
        name: values.name ?? steamId,
        authCode,
        shareCode,
        consent: values["text-version"]
          ? { textVersion: values["text-version"], analysis: true, researchCorpus: values.corpus }
          : undefined,
      });
      console.log(`source ${id} added`);
    } else if (command === "consent") {
      const steamId = sourceRef({ "steam-id": values["steam-id"] }).steamId as string;
      if (!values.withdraw && !values["text-version"]) {
        throw new Error("consent needs --text-version (or --withdraw)");
      }
      await store.recordConsent(steamId, {
        textVersion: values["text-version"],
        analysis: !values.withdraw,
        researchCorpus: !values.withdraw && values.corpus,
      });
      console.log(
        values.withdraw
          ? "consent withdrawn: their source is paused, and they are in no team any more"
          : "consent recorded (a paused source stays paused: resume-source)",
      );
    } else if (command === "sources") {
      for (const line of formatSources(await store.listSources())) console.log(line);
    } else if (command === "update-source") {
      const id = await store.findSource(sourceRef(values));
      const authCode = values["auth-code"]
        ? (process.env.PLAYER_AUTH_CODE ?? (await ask("New authentication code: ")))
        : undefined;
      await store.updateSource(id, { shareCode: values["share-code"], authCode });
      console.log(`source ${id} updated`);
    } else if (command === "pause-source" || command === "resume-source") {
      const id = await store.findSource(sourceRef(values));
      await store.updateSource(id, { enabled: command === "resume-source" });
      console.log(`source ${id} ${command === "resume-source" ? "resumed" : "paused"}`);
    } else if (command === "remove-source") {
      const id = await store.findSource(sourceRef(values));
      if (!values.yes)
        throw new Error(`remove-source deletes source ${id}: run it again with --yes`);
      await store.removeSource(id);
      console.log(`source ${id} removed`);
    } else if (command === "run") {
      const limits: Limits = {
        maxMatches: positiveInteger("MAX_MATCHES_PER_RUN", 20),
        maxInFlight: positiveInteger("MAX_MATCHES_IN_FLIGHT", 5),
      };
      const intervalMs = Number(process.env.COLLECTOR_INTERVAL_SECONDS ?? "3600") * 1000;
      // While a player's past matches wait in their chain, rounds come this often instead.
      const catchUpMs = positiveInteger("COLLECTOR_CATCH_UP_SECONDS", 300) * 1000;
      const tokens = botTokens();
      const held = new BotHolder(() => openForService(tokens, botAccount(), openBotSession));
      const stop = stopper(tokens, held);
      process.on("SIGTERM", stop);
      process.on("SIGINT", stop);
      const starts = new NewStarts((matchId) => store.hasMatch(matchId), NEW_START_LIMITS);
      const progress: Progress = {};
      while (true) {
        let more = false;
        let limited = false;
        try {
          await tokens.check(Boolean(process.env.BOT_PASSWORD));
          ({ more, limited } = await round(store, limits, held, progress));
        } catch (error) {
          // Logged and retried at the next round: the service itself keeps running.
          console.error(error);
          if (values.once) {
            await held.closed();
            throw error;
          }
        }
        if (values.once) {
          held.endRound(false);
          await held.closed();
          if (tokens.atRisk)
            throw new Error("the bot's new refresh token is not saved: it is lost");
          break;
        }
        // Until the next round of everyone, players who just gave their codes do not wait for it.
        let next = Date.now() + (more ? Math.min(catchUpMs, intervalMs) : intervalMs);
        // Unless Steam limits our requests: everyone waits then.
        let quietUntil = 0;
        const holdBack = () => {
          quietUntil = Date.now() + RATE_LIMIT_PAUSE_MS;
          next = Math.max(next, quietUntil);
        };
        if (limited) holdBack();
        while (Date.now() < next) {
          await sleep(Math.min(NEW_START_POLL_MS, Math.max(next - Date.now(), 0)));
          if (Date.now() < quietUntil) continue;
          try {
            const only = await starts.among(await store.startCodes());
            if (only.size === 0) continue;
            const hurried = await round(store, limits, held, progress, { only, keep: more });
            if (hurried.limited) {
              holdBack();
            } else if (hurried.more) {
              more = true;
              next = Math.min(next, Date.now() + catchUpMs);
            }
          } catch (error) {
            console.error(error);
          }
        }
      }
    } else {
      throw new Error(
        "usage: untraded-collector run [--once] | login | add-source | consent | sources" +
          " | update-source" +
          " | pause-source | resume-source | remove-source",
      );
    }
  } finally {
    await pool.end();
  }
}

/** A whole number of at least 1 from the environment, or `fallback` when unset or empty. */
function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number >= 1`);
  return value;
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
