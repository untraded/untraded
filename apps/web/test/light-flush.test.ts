// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A page sent in pieces, through the compression Next.js carries and over HTTP. The first
// measure is that compression as it comes: if an upgrade changes how it flushes when told nothing,
// this test fails, and `lib/light-flush.ts` may have become useless.

import { createServer, get, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { constants, createGzip, gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { flushLightly } from "../src/lib/light-flush";

const compression = createRequire(import.meta.url)("next/dist/compiled/compression")();

/** A page's text: the same markup on every row, with its own values. */
const PAGE = Array.from(
  { length: 400 },
  (_, i) =>
    `<li class="flex items-center justify-between gap-3 border-t px-4 py-2 text-sm"><a class="font-semibold underline-offset-4 hover:underline" href="/rows/${(i * 7919) % 10007}">Row ${i}</a><span class="font-mono text-xs tabular-nums">${(i * 104729) % 99991}</span></li>`,
).join("");
const PIECES = PAGE.match(/.{1,4000}/gs) ?? [];

/** What a stream cut after a flush already gives a browser. */
const readable = (chunks: Buffer[]) =>
  chunks.length === 0
    ? ""
    : gunzipSync(Buffer.concat(chunks), { finishFlush: constants.Z_SYNC_FLUSH }).toString();

/** The page's bytes on the wire, each piece sent only once the one before can be read whole. */
async function sent(): Promise<number> {
  const chunks: Buffer[] = [];
  const server = createServer(async (request, response) => {
    compression(request, response, () => {});
    response.setHeader("Content-Type", "text/html");
    let page = "";
    for (const piece of PIECES) {
      page += piece;
      response.write(piece);
      (response as ServerResponse & { flush: () => void }).flush();
      await vi
        .waitFor(() => expect(readable(chunks) === page).toBe(true), {
          interval: 2,
          timeout: 10_000,
        })
        .catch((error) => response.destroy(error));
    }
    response.end();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    await new Promise<void>((resolve, reject) => {
      get(
        {
          host: "127.0.0.1",
          port: (server.address() as AddressInfo).port,
          headers: { "accept-encoding": "gzip, deflate, br, zstd" },
        },
        (response) => {
          if (response.headers["content-encoding"] !== "gzip")
            return reject(new Error("the page did not come in gzip"));
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", resolve);
          response.on("error", reject);
        },
      ).on("error", reject);
    });
  } finally {
    server.close();
  }
  const whole = Buffer.concat(chunks);
  expect(gunzipSync(whole).toString() === PAGE).toBe(true);
  return whole.length;
}

/** The size of the same text written twice, flushed in between. */
function twice(flush: (stream: ReturnType<typeof createGzip>, done: () => void) => void) {
  return new Promise<number>((resolve, reject) => {
    const stream = createGzip();
    let size = 0;
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
    });
    stream.on("end", () => resolve(size));
    stream.on("error", reject);
    stream.write(PIECES[0]);
    flush(stream, () => stream.end(PIECES[0]));
  });
}

// Room for a busy machine: it takes under a second.
describe("a page sent in pieces", { timeout: 30_000 }, () => {
  it("weighs about what it does in one, and each piece can be read as it comes", async () => {
    expect(PIECES.length).toBeGreaterThan(20);
    const before = await sent();
    flushLightly();
    const after = await sent();
    const whole = gzipSync(PAGE).length;
    expect(before).toBeGreaterThan(whole * 1.5);
    expect(after).toBeLessThan(whole * 1.35);
  });

  it("leaves a flush that is named as it is, and still says when it is done", async () => {
    flushLightly();
    // Twice is once.
    flushLightly();
    const full = await twice((stream, done) => stream.flush(constants.Z_FULL_FLUSH, done));
    const sync = await twice((stream, done) => stream.flush(constants.Z_SYNC_FLUSH, done));
    expect(await twice((stream, done) => stream.flush(done))).toBe(sync);
    expect(full).toBeGreaterThan(sync * 1.2);
  });
});
