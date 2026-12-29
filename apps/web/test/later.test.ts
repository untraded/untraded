// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server.edge";
import { describe, expect, it, vi } from "vitest";

const now = vi.hoisted(() => ({ accept: "" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ accept: now.accept }) }));

const { Later } = await import("../src/components/later");

/** What the server sends, piece by piece. */
async function pieces(): Promise<string[]> {
  const page = createElement(
    "main",
    null,
    "first screen",
    createElement(Later, null, createElement("p", null, "below")),
  );
  const found: string[] = [];
  const reader = (await renderToReadableStream(page)).pipeThrough(new TextDecoderStream());
  for await (const piece of reader as unknown as AsyncIterable<string>) found.push(piece);
  return found;
}

describe("Later", () => {
  it("sends what stands below after the first screen of a document", async () => {
    now.accept = "text/html,application/xhtml+xml,*/*;q=0.8";
    const [first = "", ...rest] = await pieces();
    expect(first).toContain("first screen");
    expect(first).not.toContain("below");
    expect(rest.join("")).toContain("below");
  });

  it.each(["*/*", "text/x-component"])("waits for nothing when %s is asked for", async (accept) => {
    now.accept = accept;
    const wait = vi.spyOn(globalThis, "setTimeout");
    expect((await pieces()).join("")).toContain("below");
    expect(wait.mock.calls.filter(([, ms]) => ms === 20)).toEqual([]);
    wait.mockRestore();
  });
});
