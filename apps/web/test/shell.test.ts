// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { isUnder, sectionOf } from "../src/components/shell/nav";
import { pickTheme } from "../src/i18n/locale";

describe("shell", () => {
  it("marks the section a page belongs to", () => {
    expect(sectionOf("/")).toBe("home");
    expect(sectionOf("/sessions")).toBe("sessions");
    expect(sectionOf("/sessions/0000")).toBe("sessions");
    expect(sectionOf("/matches/0000")).toBe("matches");
    expect(sectionOf("/settings")).toBe("settings");
    expect(sectionOf("/formulas/base.adr")).toBe("formulas");
    expect(sectionOf("/upload")).toBe("upload");
    expect(sectionOf("/team/lineups")).toBeNull();
    expect(sectionOf("/progress")).toBe("progress");
    expect(sectionOf("/habits")).toBe("habits");
    expect(sectionOf("/admin")).toBe("admin");
    expect(sectionOf("/admin/health")).toBe("admin");
    expect(sectionOf("/report")).toBeNull();
    expect(sectionOf("/sessionsx")).toBeNull();
  });

  it("marks the More tab on the pages its panel leads to", () => {
    const panel = ["/habits", "/progress", null, undefined, "/settings"];
    expect(isUnder("/habits", panel)).toBe(true);
    expect(isUnder("/progress", panel)).toBe(true);
    expect(isUnder("/settings/source", panel)).toBe(true);
    expect(isUnder("/", panel)).toBe(false);
    expect(isUnder("/matches/0000", panel)).toBe(false);
    expect(isUnder("/habitsx", panel)).toBe(false);
  });

  it("follows the system unless the player chose a theme", () => {
    expect(pickTheme(undefined)).toBe("system");
    expect(pickTheme("dark")).toBe("dark");
    expect(pickTheme("light")).toBe("light");
    expect(pickTheme("purple")).toBe("system");
  });
});
