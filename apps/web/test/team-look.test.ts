// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a review found out of sight in the team's pages, once: a round chosen far down a list as long
// as the page, a team's initials in the colour of their own square.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SpaceBadge } from "@/components/shell/space-trigger";
import { LIST_BODY, ROUNDS } from "@/components/teams/overlay-layout";
import { cn } from "@/lib/cn";

const space = {
  key: "northwind",
  name: "Northwind",
  menuName: "Northwind",
  badge: "NO",
  team: true,
  line: "Owner",
  role: "Owner",
  href: "/teams/northwind",
  label: "Switch workspace: Northwind",
};

describe("the rounds under a team's radar", () => {
  it("scroll in a place of their own, freed only where the radar's height bounds it", () => {
    const look = ROUNDS.split(" ");
    expect(look).toContain("max-h-96");
    expect(look).toContain("overflow-y-auto");
    expect(look).toContain("md:@3xl:max-h-none");
    expect(LIST_BODY.split(" ")).toContain("md:@3xl:absolute");
  });
});

describe("a team's badge", () => {
  it("keeps the colour of its initials on the active row of the menu", () => {
    const html = renderToStaticMarkup(createElement(SpaceBadge, { space }));
    expect(html).toContain("text-background!");
    // The row colours all it holds: only a colour set over it stays.
    expect(cn("text-background!", "text-accent-foreground")).toContain("text-background!");
    expect(
      renderToStaticMarkup(createElement(SpaceBadge, { space: { ...space, team: false } })),
    ).not.toContain("text-background");
  });
});
