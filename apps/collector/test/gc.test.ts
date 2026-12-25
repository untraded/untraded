// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The bot's session on the real steam-user, without a network: its logon is replaced, and what it
// sends to Steam is answered here. So an update of the library that breaks the renewal fails here.
import { EventEmitter } from "node:events";
import type GlobalOffensive from "globaloffensive";
import SteamUser from "steam-user";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TokenRefused } from "../src/bot-token.js";
import { openBotSession, type SteamClients } from "../src/gc.js";
import { fakeToken } from "./fake-token.js";

const kept = fakeToken(-150, 50);
const renewed = fakeToken(0, 200);
/** What Steam gives with it: a token for the web, not one to log on with. */
const access = fakeToken(0, 1, { aud: ["client", "web"] });

/** CAuthentication_AccessToken_GenerateForApp_Response: access_token = 1, refresh_token = 2. */
function answer(accessToken: string, refreshToken?: string): Buffer {
  const field = (number: number, text: string) => {
    const bytes = Buffer.from(text);
    const length = [(bytes.length & 0x7f) | 0x80, bytes.length >> 7]; // 128 to 16383 bytes
    return Buffer.concat([Buffer.from([(number << 3) | 2, ...length]), bytes]);
  };
  return Buffer.concat([
    field(1, accessToken),
    refreshToken ? field(2, refreshToken) : Buffer.alloc(0),
  ]);
}

type Reply = { eresult: number; body?: Buffer } | "silence";

function clients(reply: Reply, onLogOn?: (user: SteamUser) => void) {
  const sent: { job: string; body: Buffer; answer(late: Buffer): void }[] = [];
  const gc = new EventEmitter();
  const user = new SteamUser({ autoRelogin: false, dataDirectory: null });
  Object.assign(user, {
    logOn: () => {
      onLogOn?.(user);
      user.emit("loggedOn", {} as never, {} as never);
    },
    requestFreeLicense: async () => ({}),
    gamesPlayed: () => gc.emit("connectedToGC"),
    logOff: () => {
      user.emit("disconnected", 0, "Logged off");
    },
    _send: (
      header: { proto: { target_job_name: string } },
      body: Uint8Array,
      callback: (body: { toBuffer(): Buffer }, header: object) => void,
    ) => {
      sent.push({
        job: header.proto.target_job_name,
        body: Buffer.from(body),
        answer: (late) => callback({ toBuffer: () => late }, { proto: { eresult: 1 } }),
      });
      if (reply === "silence") return;
      const { eresult, body: data = Buffer.alloc(0) } = reply;
      callback({ toBuffer: () => data }, { proto: { eresult, error_message: kept } });
    },
  });
  const steam: SteamClients = { user: () => user, gc: () => gc as unknown as GlobalOffensive };
  return { steam, sent, user };
}

const credentials = { refreshToken: kept, accountName: "bot", password: "", interactive: false };

afterEach(() => {
  vi.useRealTimers();
});

describe("openBotSession", () => {
  it("renews the token over the bot's connection", async () => {
    const received: string[] = [];
    const { steam, sent, user } = clients({ eresult: 1, body: answer(access, renewed) });
    const details = { access_token: kept };
    Object.assign(user, { _logOnDetails: details });
    const session = await openBotSession(credentials, async (t) => received.push(t), steam);
    expect(sent).toEqual([]); // only when asked
    expect(await session.renewToken()).toBe(true);
    expect(received).toEqual([renewed]);
    expect(details.access_token).toBe(renewed); // for the library's own logons to the web
    expect(sent.map((one) => one.job)).toEqual(["Authentication.GenerateAccessTokenForApp#1"]);
    expect(sent[0]?.body.includes(kept)).toBe(true);
    expect(sent[0]?.body.subarray(-2)).toEqual(Buffer.from([0x18, 1])); // renewal_type = Allow
  });

  it("keeps the token when Steam gives no other", async () => {
    const received: string[] = [];
    const { steam } = clients({ eresult: 1, body: answer(access) });
    const session = await openBotSession(credentials, async (t) => received.push(t), steam);
    expect(await session.renewToken()).toBe(false);
    expect(received).toEqual([]);
  });

  it("survives a refusal, whose text it does not repeat", async () => {
    const { steam } = clients({ eresult: 15 });
    const session = await openBotSession(credentials, async () => undefined, steam);
    await expect(session.renewToken()).rejects.toThrow(/^Steam answered AccessDenied$/);
    expect(session.dead).toBe(false);
  });

  it("does not wait for ever for an answer, but keeps a token that comes late", async () => {
    const received: string[] = [];
    const { steam, sent } = clients("silence");
    const session = await openBotSession(credentials, async (t) => received.push(t), steam);
    vi.useFakeTimers();
    const outcome = expect(session.renewToken()).rejects.toThrow(/former token may no longer/);
    await vi.advanceTimersByTimeAsync(30_000);
    await outcome;
    sent[0]?.answer(answer(access, renewed));
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toEqual([renewed]);
  });

  it("stays logged on, when it is closed, until the answer or for 2 minutes", async () => {
    for (const late of [true, false]) {
      const received: string[] = [];
      const { steam, sent, user } = clients("silence");
      let loggedOff = false;
      user.once("disconnected", () => {
        loggedOff = true;
      });
      const session = await openBotSession(credentials, async (t) => received.push(t), steam);
      vi.useFakeTimers();
      const outcome = expect(session.renewToken()).rejects.toThrow(/no answer/);
      await vi.advanceTimersByTimeAsync(30_000);
      await outcome;
      const closed = session.close();
      expect(session.dead).toBe(true);
      await vi.advanceTimersByTimeAsync(89_000);
      expect(loggedOff).toBe(false);
      if (late) sent[0]?.answer(answer(access, renewed));
      await vi.advanceTimersByTimeAsync(late ? 0 : 1000);
      await closed;
      expect(loggedOff).toBe(true);
      expect(received).toEqual(late ? [renewed] : []);
      vi.useRealTimers();
    }
  });

  it("logs off at once when no renewal is awaited, or when Steam has gone", async () => {
    const { steam, user } = clients("silence");
    const session = await openBotSession(credentials, async () => undefined, steam);
    const renewing = expect(session.renewToken()).rejects.toThrow(/no answer from Steam/);
    user.emit("disconnected", 3, "NoConnection");
    await renewing; // without its 30 seconds
    await session.close();

    const other = clients("silence");
    let loggedOff = false;
    other.user.once("disconnected", () => {
      loggedOff = true;
    });
    const idle = await openBotSession(credentials, async () => undefined, other.steam);
    void idle.close();
    expect(loggedOff).toBe(true);
  });

  it("takes a refusal for the token's at the logon only", async () => {
    const denied = () => Object.assign(new Error("AccessDenied"), { eresult: 15 });
    const refused = clients("silence", (user) => user.emit("error", denied()));
    const logon = openBotSession(credentials, async () => undefined, refused.steam);
    await expect(logon).rejects.toBeInstanceOf(TokenRefused);

    const byPassword = clients("silence", (user) => user.emit("error", denied()));
    const typed = { ...credentials, refreshToken: undefined, password: "p" };
    const failure = await openBotSession(typed, async () => undefined, byPassword.steam).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).not.toBeInstanceOf(TokenRefused);

    const later = clients("silence");
    const license = denied();
    Object.assign(later.user, { requestFreeLicense: () => Promise.reject(license) });
    await expect(openBotSession(credentials, async () => undefined, later.steam)).rejects.toBe(
      license,
    );
  });

  it("opens, or fails, only once a new token is written", async () => {
    for (const failing of [false, true]) {
      let write = () => {};
      const written = new Promise<void>((resolve) => {
        write = resolve;
      });
      const { steam } = clients("silence", (user) => {
        user.emit("refreshToken", renewed);
        if (failing) user.emit("error", Object.assign(new Error("Busy"), { eresult: 10 }));
      });
      let settled = false;
      const session = openBotSession(credentials, () => written, steam);
      const done = session.then(
        () => "open",
        (error: Error) => error.message,
      );
      void done.then(() => {
        settled = true;
      });
      await new Promise((later) => setTimeout(later, 20));
      expect(settled).toBe(false);
      write();
      expect(await done).toBe(failing ? "Busy" : "open");
    }
  });
});
