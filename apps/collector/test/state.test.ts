// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { historyPath, loadHistory, loadState, replaceFile, saveState } from "../src/state.js";

let directory: string;
let path: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "collector-state-"));
  path = join(directory, ".state.json");
});
afterEach(() => rm(directory, { recursive: true, force: true }));

describe("the state file", () => {
  it("is empty when there is none, and creates its directory", async () => {
    expect(await loadState(path)).toEqual({});
    const deeper = join(directory, "data", ".state.json");
    await saveState(deeper, { botRefreshToken: "a" });
    expect(await loadState(deeper)).toEqual({ botRefreshToken: "a" });
  });

  it("is replaced whole, keeps its other fields and leaves nothing beside it", async () => {
    await writeFile(path, JSON.stringify({ knownCodes: ["x"], botRefreshToken: "old" }));
    const former = await stat(path, { bigint: true });
    await saveState(path, { botRefreshToken: "new" });
    // Another file took its name: the former one was never open for writing.
    expect((await stat(path, { bigint: true })).ino).not.toBe(former.ino);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      knownCodes: ["x"],
      botRefreshToken: "new",
    });
    expect(await readdir(directory)).toEqual([".state.json"]);
  });

  it.skipIf(process.platform === "win32")("is readable by its owner alone", async () => {
    await writeFile(path, "{}", { mode: 0o644 });
    await saveState(path, { botRefreshToken: "a" });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("says that it is damaged, without quoting it", async () => {
    for (const text of ['{"botRefreshToken": "SECRET', "SECRET", "", '["SECRET"]', "null"]) {
      await writeFile(path, text);
      const error = await loadState(path).then(
        () => undefined,
        (reason: Error) => reason,
      );
      expect(error?.message, text).toMatch(/is damaged/);
      expect(`${error?.message}${error?.stack}${error?.cause}`).not.toContain("SECRET");
    }
    await writeFile(path, '{"botRefreshToken": 12}');
    await expect(loadState(path)).rejects.toThrow(/is damaged/);
  });

  it("says when it cannot be read at all", async () => {
    await mkdir(path);
    await expect(loadState(path)).rejects.toThrow(/cannot read .*\(E[A-Z]+\)/);
  });

  it("replaces a damaged file", async () => {
    await writeFile(path, '{"botRefr');
    await saveState(path, { botRefreshToken: "new" });
    expect(await loadState(path)).toEqual({ botRefreshToken: "new" });
  });

  it("removes the temporary files a crash left, and nothing else", async () => {
    const id = "0b0e1f5c-3a52-4c55-9d0c-7c1f5a1f2b3c";
    const old = `.state.json.${id}.tmp`;
    const spared = [
      `.state.json.${id.replace("0b", "1b")}.tmp`, // recent: another process may be writing it
      ".state.json.backup.tmp",
      `.state.json.${id}`,
      `other.json.${id}.tmp`,
    ];
    const longAgo = new Date(Date.now() - 2 * 3_600_000);
    for (const name of [old, ...spared]) {
      await writeFile(join(directory, name), "");
      if (name !== spared[0]) await utimes(join(directory, name), longAgo, longAgo);
    }
    await saveState(path, { botRefreshToken: "new" });
    expect((await readdir(directory)).sort()).toEqual([".state.json", ...spared].sort());
  });

  it("has a history beside it, empty when it cannot be read", async () => {
    const history = historyPath(path);
    expect(history.startsWith(path)).toBe(true); // ignored and deleted with the state
    expect(await loadHistory(history)).toEqual({});
    const content = {
      renewalAskedAt: "2026-01-01T00:00:00.000Z",
      refused: { ab: "2026-01-01T00:00:00.000Z" },
    };
    await replaceFile(history, content);
    expect(await loadHistory(history)).toEqual(content);
    for (const text of ["{", "[]", '{"renewalAskedAt": 5, "refused": null}']) {
      await writeFile(history, text);
      expect(await loadHistory(history), text).toEqual({});
    }
  });

  it("leaves no temporary file behind when it cannot replace the file", async () => {
    await mkdir(path);
    await writeFile(join(path, "in-the-way"), "");
    await expect(saveState(path, { botRefreshToken: "new" })).rejects.toThrow();
    expect(await readdir(directory)).toEqual([".state.json"]);
  });
});
