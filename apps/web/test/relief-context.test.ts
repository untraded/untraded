// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";
import { openContext, releaseContext } from "../src/components/relief/engine/context";
import { modelWanted } from "../src/lib/relief/wish";

describe("the graphics card", () => {
  it("is not asked for a model it would not draw itself", () => {
    const getContext = vi.fn((_kind: string, _asked: WebGLContextAttributes) => null);
    const canvas = { getContext } as unknown as HTMLCanvasElement;
    expect(openContext(canvas)).toBeNull();
    openContext(canvas, { anyway: true });
    expect(getContext.mock.calls.map(([, asked]) => asked.failIfMajorPerformanceCaveat)).toEqual([
      true,
      false,
    ]);
  });

  it("is given back once, and never when it left by itself", () => {
    let lost = false;
    const loseContext = vi.fn(() => {
      lost = true;
    });
    const gl = {
      isContextLost: () => lost,
      getExtension: () => ({ loseContext }),
    } as unknown as WebGL2RenderingContext;
    releaseContext(null);
    releaseContext(gl);
    releaseContext(gl);
    expect(loseContext).toHaveBeenCalledTimes(1);
  });
});

describe("a model that comes by itself", () => {
  afterEach(() => vi.unstubAllGlobals());
  const visit = ({ webgl = true, saveData = false, calm = false }) => {
    vi.stubGlobal("WebGL2RenderingContext", webgl ? class {} : undefined);
    vi.stubGlobal("navigator", { connection: { saveData } });
    vi.stubGlobal("matchMedia", () => ({ matches: calm }));
    return modelWanted();
  };

  it("stays away from who counts their data, wants no motion, or cannot draw it", () => {
    expect(visit({})).toBe(true);
    expect(visit({ saveData: true })).toBe(false);
    expect(visit({ calm: true })).toBe(false);
    expect(visit({ webgl: false })).toBe(false);
  });

  it("comes where the browser says nothing of the data", () => {
    visit({});
    vi.stubGlobal("navigator", {});
    expect(modelWanted()).toBe(true);
  });
});
