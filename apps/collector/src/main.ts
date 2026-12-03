// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The collector (`pnpm start <command>`): follows players' Valve matches and queues their demos for the worker.
//
//   run [--once]   collect every COLLECTOR_INTERVAL_SECONDS (default 3600)
//   login          logs the bot in once, asking for Steam Guard, and keeps its refresh token
//   add-source     follows a player: --steam-id, --name, --share-code; the authentication
//                  code is asked on the terminal (or PLAYER_AUTH_CODE)
//                  --text-version V [--corpus] records their consent at the same time
//   consent        records a player's consent: --steam-id, --text-version, --corpus (box 2);
//                  --withdraw withdraws it (then remove-source stops following them)
//   sources        lists the followed players (never their authentication code)
//   update-source  --share-code to restart the chain there, --auth-code to type a new code
//   pause-source, resume-source
//   remove-source  --yes: stops following the player and deletes their authentication code
//                  (their matches and their access to the site stay)
//
// The source commands take --source <id>, or --steam-id when the player has a single source.
//
// Environment: UNTRADED_DATABASE_URL, UNTRADED_SECRET_KEY, STEAM_WEB_API_KEY, BOT_ACCOUNT_NAME,
// BOT_PASSWORD (login only), BOT_REFRESH_TOKEN (seeds the state), COLLECTOR_DATA_DIR,
// COLLECTOR_INTERVAL_SECONDS, MAX_MATCHES_PER_RUN (20), MAX_MATCHES_IN_FLIGHT (5: a player's
// matches between recorded and parsed; the rest of their chain waits for the next rounds),
// COLLECTOR_CATCH_UP_SECONDS (300: the time between rounds while a chain has more waiting).

import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { collect, type Deps, type GcSession, type Limits } from "./collect.js";
import { connectionString, PgStore } from "./db.js";
import { type BotSession, openBotSession } from "./gc.js";
import { secretKey } from "./secrets.js";
import { nextShareCode } from "./share-codes.js";
import { formatSources, sourceRef } from "./sources.js";
import { loadState, saveState } from "./state.js";

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

const statePath = () => join(process.env.COLLECTOR_DATA_DIR ?? "data", ".state.json");

async function bot(interactive: boolean): Promise<BotSession> {
  const path = statePath();
  const state = await loadState(path);
  return openBotSession(
    {
      refreshToken: state.botRefreshToken ?? process.env.BOT_REFRESH_TOKEN,
      accountName: requireEnv("BOT_ACCOUNT_NAME"),
      password: process.env.BOT_PASSWORD ?? "",
      interactive,
    },
    async (token) => {
      state.botRefreshToken = token;
      await saveState(path, state);
    },
  );
}

/** The bot's session, kept between catch-up rounds: one Steam logon, not one every 5 minutes. */
interface HeldBot {
  session?: BotSession | undefined;
}

/** Collects once; returns whether a source stopped at a limit with more of its chain left. */
async function round(store: PgStore, limits: Limits, held: HeldBot): Promise<boolean> {
  const apiKey = requireEnv("STEAM_WEB_API_KEY");
  const deps: Deps = {
    store,
    nextShareCode: (params) => nextShareCode({ apiKey, ...params }),
    gc: async (): Promise<GcSession> => {
      held.session ??= await bot(false);
      return held.session;
    },
    sleep,
    log: (message) => console.log(message),
  };
  let more = false;
  let gcFailed = false;
  try {
    for (const report of await collect(deps, limits)) {
      more ||= report.more === true;
      gcFailed ||= report.gcFailed === true;
      const error = report.error ? `, ${report.error}` : "";
      const full = report.full ? ", waiting for its matches on their way" : "";
      console.log(`${report.source}: ${report.recorded} new match(es)${full}${error}`);
    }
  } finally {
    // Kept only for the next catch-up round, and only if the Game Coordinator answered: a round
    // that throws, or where it failed, starts afresh with a new logon.
    if (!more || gcFailed) {
      held.session?.close();
      held.session = undefined;
    }
  }
  return more;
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
    const session = await bot(true);
    session.close();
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
      console.log(values.withdraw ? "consent withdrawn" : "consent recorded");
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
      const held: HeldBot = {};
      while (true) {
        let more = false;
        try {
          more = await round(store, limits, held);
        } catch (error) {
          held.session?.close();
          held.session = undefined;
          // Logged and retried at the next round: the service itself keeps running.
          console.error(error);
          if (values.once) throw error;
        }
        if (values.once) {
          held.session?.close();
          break;
        }
        await sleep(more ? Math.min(catchUpMs, intervalMs) : intervalMs);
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
