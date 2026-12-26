// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * The bot's local state, in COLLECTOR_DATA_DIR (a volume in a container). It holds a secret,
 * the bot's refresh token: file mode 600. The spike's `.state.json` is compatible.
 */
export interface State {
  botRefreshToken?: string;
}

/**
 * What Steam answered, in a file of its own beside the state. The state is then written only with a
 * new token: the service cannot put a former one back over the one `login` just wrote.
 */
export interface History {
  /** When Steam was last asked to renew a token (ISO date). */
  renewalAskedAt?: string;
  /** The tokens Steam refused (their SHA-256), and when. */
  refused?: Record<string, string>;
}

/** Covered by the same ignore patterns as the state: `.state.json*`. */
export const historyPath = (statePath: string) => `${statePath}.history`;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A temporary file this old belongs to a process that died: writing one takes a moment. */
const STALE_MS = 3_600_000;

/** What went wrong with a file, as its code (`ENOSPC`): never a text that could quote the file. */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unknown error";
}

/** The file is there and the system does not give it: what it holds may still be good. */
export class Unreadable extends Error {}

/** Empty when there is no file yet; throws when there is one that cannot be read. */
async function loadObject(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return {};
    throw new Unreadable(`cannot read ${path} (${errorCode(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Without the parser's message, which quotes the text: a piece of the token.
    throw new Error(`${path} is damaged (not JSON)`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} is damaged (not an object)`);
  }
  return value as Record<string, unknown>;
}

export async function loadState(path: string): Promise<State> {
  const { botRefreshToken, ...others } = await loadObject(path);
  if (botRefreshToken === undefined) return others;
  if (typeof botRefreshToken !== "string") {
    throw new Error(`${path} is damaged (its token is not a text)`);
  }
  return { ...others, botRefreshToken };
}

/** Empty when it cannot be read: it only spares Steam a few requests. */
export async function loadHistory(path: string): Promise<History> {
  const { renewalAskedAt, refused } = await loadObject(path).catch(
    (): Record<string, unknown> => ({}),
  );
  return {
    ...(typeof renewalAskedAt === "string" ? { renewalAskedAt } : {}),
    ...(typeof refused === "object" && refused !== null
      ? { refused: refused as Record<string, string> }
      : {}),
  };
}

export async function saveState(path: string, state: State): Promise<void> {
  // Keeps the other fields of an existing file (e.g. the spike's). A damaged one is replaced.
  await replaceFile(path, { ...(await loadState(path).catch(() => ({}))), ...state });
}

/**
 * Replaces the file in one step: written beside it, flushed to the disk, then renamed over it. A
 * crash or a full disk leaves the former file whole.
 */
export async function replaceFile(path: string, content: object): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(content, null, 2)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  await syncDirectory(dirname(path));
  await removeStale(path);
}

/** Removes what a crash between the writing and the renaming left: a file with a token in it. */
export async function removeStale(path: string): Promise<void> {
  const prefix = `${basename(path)}.`;
  try {
    for (const name of await readdir(dirname(path))) {
      if (!name.startsWith(prefix) || !name.endsWith(".tmp")) continue;
      if (!UUID.test(name.slice(prefix.length, -".tmp".length))) continue;
      const file = join(dirname(path), name);
      // A recent one may be another process's (`login`), about to be renamed.
      if (Date.now() - (await stat(file)).mtimeMs > STALE_MS) await rm(file, { force: true });
    }
  } catch {
    // Not worth a failure: the next save tries again.
  }
}

/** Makes the rename itself survive a power cut. Windows does not open directories: skipped. */
async function syncDirectory(path: string): Promise<void> {
  try {
    const directory = await open(path, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    // The new file is in place already.
  }
}
