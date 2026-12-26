// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useStartImport } from "@/components/extension/use-start-import";

const MARK = "acace68be9a7c9c1";
const ORIGIN = "https://app.test";
const post = vi.fn();
const outOfDate = vi.fn(async () => false);
let page: EventTarget;
let root: Root;
let hook: ReturnType<typeof useStartImport>;

function Probe({ mark }: { mark: string }) {
  hook = useStartImport(mark, outOfDate);
  return null;
}
const render = (mark = MARK) => act(async () => root.render(createElement(Probe, { mark })));
const press = () => act(async () => hook.begin());
const forget = () => act(async () => hook.forget());
const answer = (ok: boolean, reason: string | null = null) =>
  act(async () => {
    const data = { type: "untraded:started", ok, reason };
    page.dispatchEvent(Object.assign(new Event("message"), { data, origin: ORIGIN, source: page }));
  });

beforeEach(async () => {
  // The hook draws nothing: React only needs an element to hold on to.
  const ownerDocument = Object.assign(new EventTarget(), { nodeType: 9 });
  const element = Object.assign(new EventTarget(), { nodeType: 1, tagName: "DIV", ownerDocument });
  page = Object.assign(new EventTarget(), {
    location: { origin: ORIGIN },
    postMessage: post,
    setTimeout,
    clearTimeout,
    HTMLIFrameElement: class {}, // where React looks for the focus
  });
  vi.stubGlobal("window", page);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  post.mockClear();
  outOfDate.mockReset().mockResolvedValue(false);
  const { createRoot } = await import("react-dom/client");
  root = createRoot(element as unknown as Element);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("hands over the mark, and clears a start once the list changed", async () => {
  await press();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "untraded:start", link: MARK }, ORIGIN);
  await forget();
  expect(hook.state).toBe("starting"); // the extension is about to answer
  await answer(true);
  expect(hook.state).toBe("started");
  await forget();
  expect(hook.state).toBe("idle");
});

it("another account signed in beside: says so until the next press, whatever its list", async () => {
  outOfDate.mockResolvedValue(true);
  await press();
  await answer(false, "other_link");
  expect(hook.state).toEqual({ kind: "stale" });
  // The page renders again for that account, and its list is another one.
  await render("0123456789abcdef");
  await forget();
  expect(hook.state).toEqual({ kind: "stale" });
  expect(outOfDate).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledOnce(); // nothing starts by itself
  await press();
  expect(hook.state).toBe("starting");
  expect(post).toHaveBeenLastCalledWith(
    { type: "untraded:start", link: "0123456789abcdef" },
    ORIGIN,
  );
});

it("says that the extension is not linked only when the page is up to date", async () => {
  await press();
  await answer(false, "other_link");
  expect(hook.state).toEqual({ kind: "unlinked" });
  await render("0123456789abcdef"); // linked meanwhile
  expect(hook.state).toBe("idle");
});

it("asks nothing more for any other reason", async () => {
  await press();
  await answer(false, "quota");
  expect(hook.state).toEqual({ kind: "refusal", key: "quota" });
  expect(outOfDate).not.toHaveBeenCalled();
});

it("drops what an earlier answer led to", async () => {
  let tell: (old: boolean) => void = () => {};
  const checked = new Promise<boolean>((resolve) => {
    tell = resolve;
  });
  outOfDate.mockReturnValue(checked);
  await press();
  await answer(false, "other_link");
  await answer(true);
  await act(async () => tell(true));
  expect(hook.state).toBe("started");
});
