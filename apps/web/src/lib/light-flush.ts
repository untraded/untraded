// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import zlib from "node:zlib";

type Done = () => void;
type Flush = (this: zlib.Gzip | zlib.Deflate, kind?: number | Done, done?: Done) => void;

/**
 * Makes a sync flush the default of this process's gzip and deflate streams.
 *
 * Next.js sends a page in many pieces and flushes its compression after each one, without saying
 * how. Node then does a full flush, which also empties the compression's dictionary: every piece
 * pays again for the text of the ones before, and a page weighs about twice what it should. A sync
 * flush sends each piece just as completely and keeps the dictionary. Next.js has no setting for
 * it. A caller that names its flush still gets the one it names.
 */
export function flushLightly(): void {
  for (const stream of [zlib.createGzip(), zlib.createDeflate()]) {
    const shared = Object.getPrototypeOf(stream) as { flush: Flush };
    stream.close();
    // Node defines it higher up: here, it is ours already.
    if (Object.hasOwn(shared, "flush")) continue;
    const { flush } = shared;
    shared.flush = function (kind, done) {
      if (typeof kind === "number") flush.call(this, kind, done);
      else flush.call(this, zlib.constants.Z_SYNC_FLUSH, kind ?? done);
    };
  }
}
