// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { MatchList, Me, UploadList } from "../src/lib/api";
import {
  consentGap,
  hasArrivals,
  onboardingStep,
  readPlay,
  readStart,
  sendsToWelcome,
} from "../src/lib/onboarding";

const consent = {
  text_version: "1",
  analysis: true,
  research_corpus: false,
  recorded_at: "2026-10-20T10:00:00Z",
};
const me: Me = {
  id: "u",
  steam_id: "76561190000000001",
  display_name: "you",
  admin: false,
  consent,
  consent_version: "1",
  source: { enabled: true, last_success_at: null, last_error: null },
  can_add_source: true,
};

describe("consentGap", () => {
  it("tells a text that changed from a consent withdrawn", () => {
    expect(consentGap({ ...me, consent_version: "2" })).toBe("outdated");
    const withdrawn = { ...consent, analysis: false };
    expect(consentGap({ ...me, consent: withdrawn })).toBe("withdrawn");
    expect(consentGap({ ...me, consent: withdrawn, consent_version: "2" })).toBe("withdrawn");
  });

  it("says nothing of a consent that stands, never given, or of the demo", () => {
    expect(consentGap(me)).toBeNull();
    expect(consentGap({ ...me, source: null })).toBeNull();
    expect(consentGap({ ...me, consent: null })).toBeNull();
    expect(consentGap({ ...me, demo: true, consent_version: "2" })).toBeNull();
  });
});

describe("onboardingStep", () => {
  it("asks for the consent first: missing, withdrawn, or to an older text", () => {
    expect(onboardingStep({ ...me, consent: null })).toBe("consent");
    expect(onboardingStep({ ...me, consent: { ...consent, analysis: false } })).toBe("consent");
    expect(onboardingStep({ ...me, consent_version: "2" })).toBe("consent");
  });

  it("then the codes, or says the operator follows the player", () => {
    expect(onboardingStep({ ...me, source: null })).toBe("codes");
    expect(onboardingStep({ ...me, source: null, can_add_source: false })).toBe("operator");
  });

  it("asks nothing of the public demo, which can give nothing", () => {
    expect(onboardingStep({ ...me, demo: true, consent: null, source: null })).toBeNull();
  });

  it("has nothing left once the player is followed, even with an error to fix", () => {
    expect(onboardingStep(me)).toBeNull();
    const error = { enabled: true, last_success_at: null, last_error: "403" };
    expect(onboardingStep({ ...me, source: error })).toBeNull();
  });
});

describe("hasArrivals", () => {
  const none = { matches: { items: [] }, uploads: { items: [] }, extension: { linked_at: null } };
  const match = { items: [{}] } as unknown as Pick<MatchList, "items">;
  const upload = { items: [{}] } as unknown as Pick<UploadList, "items">;

  it("sees a match, a demo sent or a linked extension, each alone enough", () => {
    expect(hasArrivals(none)).toBe(false);
    expect(hasArrivals({ ...none, matches: match })).toBe(true);
    expect(hasArrivals({ ...none, uploads: upload })).toBe(true);
    expect(hasArrivals({ ...none, extension: { linked_at: "2026-12-01T10:00:00Z" } })).toBe(true);
  });

  it("does without the extension, on an instance that has none", () => {
    expect(hasArrivals({ ...none, extension: null })).toBe(false);
  });

  it("does not know when a list could not be read, unless something else shows it", () => {
    expect(hasArrivals({ ...none, matches: null })).toBeNull();
    expect(hasArrivals({ ...none, uploads: null })).toBeNull();
    expect(hasArrivals({ ...none, matches: null, uploads: upload })).toBe(true);
  });
});

describe("sendsToWelcome", () => {
  const fresh = { start: null, teams: 0, arrivals: false };
  const player: Me = { ...me, source: null };

  it("asks a new player where they play", () => {
    expect(sendsToWelcome(player, fresh)).toBe(true);
    expect(sendsToWelcome({ ...player, can_add_source: false }, fresh)).toBe(true);
  });

  it("never holds a player who has a match, without any Steam code", () => {
    expect(sendsToWelcome(player, { ...fresh, arrivals: true })).toBe(false);
  });

  it("never asks again after an answer or a skip", () => {
    for (const start of ["faceit", "premier", "both", "later"] as const) {
      expect(sendsToWelcome(player, { ...fresh, start })).toBe(false);
    }
  });

  it("stays home when the API did not answer, rather than looping", () => {
    expect(sendsToWelcome(player, { ...fresh, arrivals: null })).toBe(false);
  });

  it("asks nothing of a team's member, a followed player or the public demo", () => {
    expect(sendsToWelcome(player, { ...fresh, teams: 1 })).toBe(false);
    expect(sendsToWelcome(me, fresh)).toBe(false);
    expect(sendsToWelcome({ ...player, demo: true, consent: null }, fresh)).toBe(false);
  });

  it("always asks for a missing or withdrawn consent, whatever is there", () => {
    const there = { start: "later", teams: 1, arrivals: true } as const;
    expect(sendsToWelcome({ ...me, consent: null }, there)).toBe(true);
    expect(sendsToWelcome({ ...me, consent: { ...consent, analysis: false } }, there)).toBe(true);
  });
});

describe("readPlay and readStart", () => {
  it("take the known answers only", () => {
    expect(readPlay("both")).toBe("both");
    expect(readPlay("later")).toBeNull();
    expect(readStart("later")).toBe("later");
    for (const value of [undefined, null, "", "FACEIT", "/evil", ["faceit"]]) {
      expect(readPlay(value)).toBeNull();
      expect(readStart(value)).toBeNull();
    }
  });
});
