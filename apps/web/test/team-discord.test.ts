// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import type { ApiResult } from "../src/lib/api";
import {
  checkedWebhook,
  DISCORD_DONE,
  DISCORD_ERRORS,
  DISCORD_LAST_ERRORS,
  DISCORD_LOCALES,
  DISCORD_MODES,
  DISCORD_START,
  type DiscordState,
  discordError,
  lastError,
  needsRelink,
  readTeamDiscord,
  WEBHOOK_MAX,
  WEBHOOK_PATTERN,
} from "../src/lib/team-discord";
import {
  NEEDS_MATCHES_READ,
  ROLE_PERMISSIONS,
  ROLE_TEMPLATES,
  togglePermission,
} from "../src/lib/team-roles";

const api = vi.hoisted(() => ({
  saveTeamDiscord: vi.fn(),
  testTeamDiscord: vi.fn(),
  removeTeamDiscord: vi.fn(),
}));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => api);
vi.mock("next/cache", () => ({ revalidatePath }));

const { discordAction } = await import("../src/app/teams/discord-actions");

/** An invented address of the right form: no webhook answers to it. */
const TOKEN = "not-a-real-token_0123";
const WEBHOOK = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;

const ok = (data: unknown = null): ApiResult => ({ ok: true, status: 200, detail: null, data });
const refusal = (status: number, detail: unknown): ApiResult => ({ ok: false, status, detail });

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries({ slug: "northwind", ...fields })) {
    data.set(name, value);
  }
  return data;
}

const send = (fields: Record<string, string>): Promise<DiscordState> =>
  discordAction(DISCORD_START, form(fields));

beforeEach(() => {
  vi.clearAllMocks();
  for (const call of Object.values(api)) call.mockResolvedValue(ok());
});

describe("a webhook's address", () => {
  it("is taken in the one form the contract allows, on Discord's own hosts", () => {
    expect(checkedWebhook(WEBHOOK)).toBe(WEBHOOK);
    expect(checkedWebhook(`  ${WEBHOOK}\n`)).toBe(WEBHOOK);
    for (const host of ["discordapp.com", "ptb.discord.com", "canary.discord.com"]) {
      const address = WEBHOOK.replace("discord.com", host);
      expect(checkedWebhook(address)).toBe(address);
    }
  });

  it("is refused in any other form", () => {
    const refused = [
      "",
      "discord.com/api/webhooks/1/abc",
      WEBHOOK.replace("https://", "http://"),
      WEBHOOK.replace("discord.com", "example.com"),
      WEBHOOK.replace("discord.com", "discord.com.example.com"),
      WEBHOOK.replace("discord.com", "evil.discord.com"),
      WEBHOOK.replace("https://", "https://user@"),
      WEBHOOK.replace("discord.com", "discord.com:8443"),
      WEBHOOK.replace("/api/webhooks/", "/api/v10/webhooks/"),
      WEBHOOK.replace("123456789012345678", "abc"),
      `${WEBHOOK}/slack`,
      `${WEBHOOK}?wait=true`,
      `${WEBHOOK}#x`,
      `${WEBHOOK} ${WEBHOOK}`,
      `${WEBHOOK}\nhttps://example.com`,
      "https://discord.com/api/webhooks/123456789012345678/",
      "https://discord.com/api/webhooks/123456789012345678/a/../../x",
      `https://discord.com/api/webhooks/1/${"a".repeat(WEBHOOK_MAX)}`,
    ];
    // A form field takes the same pattern (`pattern` is read with the `v` flag, whole value).
    const field = new RegExp(`^(?:\\s*${WEBHOOK_PATTERN}\\s*)$`, "v");
    for (const address of refused) {
      expect(checkedWebhook(address), address).toBeNull();
      if (address.length <= WEBHOOK_MAX) expect(field.test(address), address).toBe(false);
    }
    expect(field.test(` ${WEBHOOK} `)).toBe(true);
  });
});

describe("what the API says of the channel", () => {
  const link = {
    mode: "evening",
    locale: "fr",
    linked_at: "2026-12-01T10:00:00Z",
    last_posted_at: null,
    last_error: "webhook_gone",
  };

  it("is read as the contract gives it", () => {
    expect(readTeamDiscord({ available: true, can_manage: true, link })).toEqual({
      available: true,
      can_manage: true,
      link,
    });
    expect(readTeamDiscord({ available: false, can_manage: false, link: null })).toEqual({
      available: false,
      can_manage: false,
      link: null,
    });
  });

  it("keeps nothing else an API might send, an address least of all", () => {
    const read = readTeamDiscord({
      available: true,
      can_manage: true,
      webhook_url: WEBHOOK,
      link: { ...link, webhook_url: WEBHOOK, webhook_id: "123456789012345678" },
    });
    expect(JSON.stringify(read)).not.toContain(TOKEN);
    expect(JSON.stringify(read)).not.toContain("123456789012345678");
  });

  it("is nothing when it is not an answer, and never manages without a plain yes", () => {
    for (const raw of [null, undefined, "x", 3, {}, { available: "yes" }]) {
      expect(readTeamDiscord(raw)).toBeNull();
    }
    expect(readTeamDiscord({ available: true, link: { mode: "match" } })).toBeNull();
    // A date the page could not format never reaches it.
    expect(readTeamDiscord({ available: true, link: { ...link, linked_at: "soon" } })).toBeNull();
    expect(
      readTeamDiscord({ available: true, link: { ...link, last_posted_at: "x" } })?.link
        ?.last_posted_at,
    ).toBeNull();
    expect(readTeamDiscord({ available: true, can_manage: "true", link: null })?.can_manage).toBe(
      false,
    );
  });

  it("names the last failure, a code it does not know included", () => {
    expect(lastError(null)).toBeNull();
    expect(lastError("webhook_gone")).toBe("webhook_gone");
    expect(lastError("discord_unreachable")).toBe("discord_unreachable");
    expect(lastError("webhook_unusable")).toBe("webhook_unusable");
    // A webhook that is gone, or whose channel takes no message, is to link again.
    expect(DISCORD_LAST_ERRORS.filter(needsRelink)).toEqual(["webhook_gone", "webhook_unusable"]);
    expect(needsRelink(null)).toBe(false);
    expect(lastError("<script>")).toBe("unknown");
  });
});

describe("a refusal", () => {
  it("is said by its code, the demo's as read-only", () => {
    for (const status of [400, 403, 404, 409, 422, 429, 502, 503]) {
      for (const code of DISCORD_ERRORS) expect(discordError(refusal(status, code))).toBe(code);
    }
    expect(discordError(refusal(403, "demo"))).toBe("read_only");
    expect(discordError(refusal(403, "not_a_member"))).toBe("team_not_found");
    // A name every object has is no code and no field.
    expect(discordError(refusal(409, "constructor"))).toBe("failed");
    expect(discordError(refusal(422, { field: "constructor" }))).toBe("failed");
    expect(discordError(refusal(422, [{ loc: ["body", "__proto__"] }]))).toBe("failed");
    expect(discordError(refusal(409, { reason: "not_linked" }))).toBe("not_linked");
  });

  it("falls back on the status, and on the field a 422 names", () => {
    expect(discordError(refusal(403, null))).toBe("forbidden");
    expect(discordError(refusal(429, null))).toBe("rate_limited");
    expect(discordError(refusal(500, "boom"))).toBe("failed");
    expect(discordError(refusal(503, null))).toBe("failed");
    expect(discordError(refusal(422, { field: "mode" }))).toBe("mode_invalid");
    expect(discordError(refusal(422, { field: "locale" }))).toBe("locale_invalid");
    expect(discordError(refusal(422, { field: "other" }))).toBe("failed");
  });

  it("never repeats what a validation error holds of the address", () => {
    const detail = [{ loc: ["body", "webhook_url"], msg: `bad ${WEBHOOK}`, input: WEBHOOK }];
    expect(discordError(refusal(422, detail))).toBe("webhook_invalid");
    expect(discordError(refusal(400, WEBHOOK))).toBe("failed");
    expect(discordError(refusal(400, { reason: WEBHOOK }))).toBe("failed");
  });

  it("has a message in both languages, as every outcome and choice has", () => {
    for (const { teams } of [english, french]) {
      const { discord } = teams;
      expect(Object.keys(discord.errors).sort()).toEqual([...DISCORD_ERRORS].sort());
      expect(Object.keys(discord.done).sort()).toEqual([...DISCORD_DONE].sort());
      expect(Object.keys(discord.lastError).sort()).toEqual([...DISCORD_LAST_ERRORS].sort());
      for (const group of [discord.modes, discord.summary]) {
        expect(Object.keys(group).sort()).toEqual([...DISCORD_MODES].sort());
      }
      for (const group of [discord.locales, discord.language]) {
        expect(Object.keys(group).sort()).toEqual([...DISCORD_LOCALES].sort());
      }
    }
    // Removing says what happens to the messages already posted.
    expect(french.teams.discord.removeConfirm).toContain("supprimés");
    expect(english.teams.discord.removeConfirm).toContain("deleted");
  });
});

describe("linking a channel", () => {
  it("sends the address once, with the moment and the language", async () => {
    const state = await send({
      intent: "link",
      webhook_url: ` ${WEBHOOK} `,
      mode: "evening",
      locale: "en",
    });
    expect(api.saveTeamDiscord).toHaveBeenCalledExactlyOnceWith("northwind", {
      webhook_url: WEBHOOK,
      mode: "evening",
      locale: "en",
    });
    expect(state).toEqual({ ...DISCORD_START, intent: "link", done: "linked", seq: 1 });
    expect(revalidatePath).toHaveBeenCalledWith("/teams/northwind/members");
  });

  it("says a replaced address as such", async () => {
    const fields = { intent: "link", webhook_url: WEBHOOK, mode: "match", locale: "fr" };
    expect((await send({ ...fields, replace: "1" })).done).toBe("replaced");
  });

  it("stops an address of another form before the API", async () => {
    for (const typed of ["", "https://example.com/api/webhooks/1/abc", `${WEBHOOK}/github`]) {
      const state = await send({
        intent: "link",
        webhook_url: typed,
        mode: "evening",
        locale: "en",
      });
      expect(state.error).toBe("webhook_invalid");
      // The choices stay; the address does not.
      expect(state).toMatchObject({ mode: "evening", locale: "en", done: null });
    }
    expect(api.saveTeamDiscord).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("never gives the address back, whatever the API answers", async () => {
    const answers = [
      refusal(422, "webhook_not_found"),
      refusal(502, "discord_unreachable"),
      refusal(422, [{ loc: ["body", "webhook_url"], input: WEBHOOK }]),
      refusal(500, `could not reach ${WEBHOOK}`),
      refusal(400, { reason: WEBHOOK, field: WEBHOOK }),
      ok({ webhook_url: WEBHOOK, link: { webhook_url: WEBHOOK } }),
    ];
    const said = ["log", "info", "warn", "error", "debug"].map((level) =>
      vi.spyOn(console, level as "log").mockImplementation(() => {}),
    );
    for (const answer of answers) {
      api.saveTeamDiscord.mockResolvedValueOnce(answer);
      const state = await send({
        intent: "link",
        webhook_url: WEBHOOK,
        mode: "match",
        locale: "fr",
      });
      expect(JSON.stringify(state)).not.toContain(TOKEN);
      expect(JSON.stringify(state)).not.toContain("webhooks");
    }
    // The page is read again after each answer, by its own address and nothing else.
    expect(revalidatePath.mock.calls).toEqual(answers.map(() => ["/teams/northwind/members"]));
    for (const spy of said) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it("says a channel that takes no webhook message, at linking and at a test", async () => {
    api.saveTeamDiscord.mockResolvedValueOnce(refusal(409, "webhook_unusable"));
    const fields = { intent: "link", webhook_url: WEBHOOK, mode: "match", locale: "fr" };
    expect((await send(fields)).error).toBe("webhook_unusable");
    api.testTeamDiscord.mockResolvedValueOnce(refusal(409, "webhook_unusable"));
    expect((await send({ intent: "test" })).error).toBe("webhook_unusable");
    for (const { teams } of [english, french]) {
      for (const said of [teams.discord.errors, teams.discord.lastError]) {
        expect(said.webhook_unusable).toMatch(/forum/);
        expect(said.webhook_unusable).toMatch(/textuel ordinaire|ordinary text/);
      }
    }
  });

  it("keeps the choices of a form the API refused", async () => {
    api.saveTeamDiscord.mockResolvedValueOnce(refusal(422, "webhook_not_found"));
    const state = await send({
      intent: "link",
      webhook_url: WEBHOOK,
      mode: "evening",
      locale: "en",
    });
    expect(state).toEqual({
      done: null,
      error: "webhook_not_found",
      intent: "link",
      mode: "evening",
      locale: "en",
      seq: 1,
    });
  });

  it("refuses a moment or a language that is not one", async () => {
    const fields = { intent: "link", webhook_url: WEBHOOK };
    expect((await send({ ...fields, mode: "daily", locale: "fr" })).error).toBe("mode_invalid");
    expect((await send({ ...fields, mode: "match", locale: "de" })).error).toBe("locale_invalid");
    expect((await send({ ...fields, locale: "fr" })).error).toBe("mode_invalid");
    expect(api.saveTeamDiscord).not.toHaveBeenCalled();
  });
});

describe("a linked channel", () => {
  it("changes its settings without the address", async () => {
    const state = await send({
      intent: "settings",
      mode: "evening",
      locale: "en",
      // A field a page never sends with the settings: it is not passed on.
      webhook_url: WEBHOOK,
    });
    expect(api.saveTeamDiscord).toHaveBeenCalledExactlyOnceWith("northwind", {
      mode: "evening",
      locale: "en",
    });
    expect(state.done).toBe("saved");
  });

  it("sends a test and says how it went", async () => {
    expect((await send({ intent: "test" })).done).toBe("tested");
    expect(api.testTeamDiscord).toHaveBeenCalledExactlyOnceWith("northwind");
    api.testTeamDiscord.mockResolvedValueOnce(refusal(429, "rate_limited"));
    expect(await send({ intent: "test" })).toMatchObject({ done: null, error: "rate_limited" });
  });

  it("is removed", async () => {
    expect((await send({ intent: "remove" })).done).toBe("removed");
    expect(api.removeTeamDiscord).toHaveBeenCalledExactlyOnceWith("northwind");
  });

  it("is read again after a refusal: someone else may have removed it", async () => {
    for (const intent of ["remove", "test", "settings"]) {
      revalidatePath.mockClear();
      for (const call of Object.values(api)) {
        call.mockResolvedValueOnce(refusal(409, "not_linked"));
      }
      const state = await send({ intent, mode: "match", locale: "fr" });
      expect(state.error).toBe("not_linked");
      expect(revalidatePath).toHaveBeenCalledExactlyOnceWith("/teams/northwind/members");
    }
    // Settings carry no address: an API that asks for one has no channel to set.
    api.saveTeamDiscord.mockResolvedValueOnce(refusal(422, "webhook_invalid"));
    expect((await send({ intent: "settings", mode: "match", locale: "fr" })).error).toBe(
      "not_linked",
    );
  });

  it("numbers its answers, so that the same one twice is said twice", async () => {
    const first = await send({ intent: "test" });
    const second = await discordAction(first, form({ intent: "test" }));
    expect([first.seq, second.seq]).toEqual([1, 2]);
    expect({ ...second, seq: 1 }).toEqual(first);
  });

  it("asks the API nothing for a request or a team it cannot name", async () => {
    const asked: Record<string, string>[] = [
      { intent: "purge" },
      { intent: "test", slug: "../admin" },
      { intent: "remove", slug: "a/b" },
      { intent: "link", slug: "", webhook_url: WEBHOOK, mode: "match", locale: "fr" },
    ];
    for (const fields of asked) expect((await send(fields)).error).toBe("failed");
    for (const call of Object.values(api)) expect(call).not.toHaveBeenCalled();
    // A slug is sent in lower case, as the API keeps it.
    await send({ intent: "test", slug: "NorthWind" });
    expect(api.testTeamDiscord).toHaveBeenCalledWith("northwind");
  });
});

describe("`discord.manage`", () => {
  it("is a permission a role may hold, said in both languages", () => {
    expect(ROLE_PERMISSIONS).toContain("discord.manage");
    for (const { teams } of [english, french]) {
      const said = teams.roleEditor.permissions.discord_manage;
      expect(said.label).toBeTruthy();
      expect(said.hint).toBeTruthy();
    }
  });

  it("needs `matches.read`, as everything that publishes the team's numbers", () => {
    expect(NEEDS_MATCHES_READ).toContain("discord.manage");
    expect(togglePermission([], "discord.manage", true)).toEqual([
      "matches.read",
      "discord.manage",
    ]);
    expect(togglePermission(["matches.read", "discord.manage"], "matches.read", false)).toEqual([]);
  });

  it("comes with the coach's template alone", () => {
    const holders = Object.entries(ROLE_TEMPLATES)
      .filter(([, permissions]) => (permissions as readonly string[]).includes("discord.manage"))
      .map(([name]) => name);
    expect(holders).toEqual(["coach"]);
  });
});
