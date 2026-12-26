// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getLocale } from "next-intl/server";
import {
  LOCALE_COOKIE,
  LOCALES,
  type Locale,
  START_COOKIE,
  THEME_COOKIE,
  THEMES,
  TONE_COOKIE,
  TONES,
} from "@/i18n/locale";
import {
  apiPost,
  apiSend,
  findNotifications,
  getMe,
  refusalCode,
  refusedField,
  SESSION_COOKIE,
} from "@/lib/api";
import { type CodeField, type CodeIssue, codeIssue, placeCodes } from "@/lib/codes";
import { GO_COOKIE, waitsForFaceit } from "@/lib/go";
import { HABIT_BAND, HABIT_ELO_BAND } from "@/lib/habits";
import { readPlay, readStart } from "@/lib/onboarding";

/** Ends the session in the database, then drops the cookie. `device` is this browser among
 * those that receive the player's notifications (`lib/push.ts`): it leaves the account first,
 * while the session still names the player. */
export async function signOut(device: string | null): Promise<void> {
  if (typeof device === "string" && /^[0-9a-f-]{36}$/i.test(device)) {
    // Whatever the answer, and without waiting long for it: the browser has dropped its
    // subscription too.
    await apiSend(`/me/notifications/push/${device}`, "DELETE", undefined, 3_000);
  }
  const store = await cookies();
  // Out of the public demo to sign in: `/faceit` still waits for that. Asked while the session is.
  const fromDemo =
    waitsForFaceit(store.get(GO_COOKIE)?.value) && (await getMe().catch(() => null))?.demo === true;
  await apiPost("/auth/logout");
  store.delete(SESSION_COOKIE);
  // The next account in this browser has its own first steps.
  store.delete(START_COOKIE);
  if (!fromDemo) store.delete(GO_COOKIE);
  redirect("/");
}

export async function setLocale(formData: FormData): Promise<void> {
  const locale = String(formData.get("locale"));
  if ((LOCALES as readonly string[]).includes(locale)) {
    const store = await cookies();
    store.set(LOCALE_COOKIE, locale as Locale, {
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
      path: "/",
    });
    // The messages sent to the player follow the site's language. Best effort: the next change
    // of their notifications sends it again.
    if (!store.has(SESSION_COOKIE)) return;
    const notifications = await findNotifications();
    if (notifications?.push.enabled || notifications?.discord.enabled) {
      await apiSend("/me/notifications", "PUT", { locale });
    }
  }
}

export async function setTone(formData: FormData): Promise<void> {
  const tone = String(formData.get("tone"));
  if ((TONES as readonly string[]).includes(tone)) {
    (await cookies()).set(TONE_COOKIE, tone, {
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
      path: "/",
    });
  }
}

export async function setTheme(formData: FormData): Promise<void> {
  const theme = String(formData.get("theme"));
  if ((THEMES as readonly string[]).includes(theme)) {
    (await cookies()).set(THEME_COOKIE, theme, {
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
      path: "/",
    });
  }
}

/**
 * "Where do you play?", on `/welcome`: FACEIT, Premier or both, each leading to its step, or later,
 * to the home page. The answer is kept in this browser only, so that the home page asks once and
 * puts the chosen way first; skipping never replaces an answer.
 */
export async function choosePlay(formData: FormData): Promise<void> {
  const play = readStart(formData.get("play"));
  if (play === null) redirect("/welcome");
  const store = await cookies();
  if (play !== "later" || readStart(store.get(START_COOKIE)?.value) === null) {
    store.set(START_COOKIE, play, { maxAge: 60 * 60 * 24 * 365, sameSite: "lax", path: "/" });
  }
  redirect(play === "later" ? "/" : `/welcome?play=${play}`);
}

/** Useful or not useful, on a priority; voting the same way again takes the vote back. */
export async function vote(formData: FormData): Promise<void> {
  const advice = String(formData.get("advice"));
  const session = String(formData.get("session"));
  const value = Number(formData.get("vote"));
  const current = Number(formData.get("current"));
  if (![1, -1].includes(value) || !/^[0-9a-f-]{36}$/.test(advice)) return;
  await apiPost(`/advice/${advice}/feedback`, { vote: value === current ? 0 : value });
  revalidatePath(`/sessions/${session}`);
}

/** Where a form goes once it is done: one of the site's own pages only. */
function next(formData: FormData, fallback: string): string {
  const target = String(formData.get("next") ?? "");
  // A path of plain characters only: no `//host`, and no backslash, which a browser would read as
  // a slash (`/\host`), nor any control character.
  return /^\/(?!\/)[\w\-./~%?=&#]*$/.test(target) ? target : fallback;
}

/**
 * Gives (or changes) the player's consent to the current text: box 1 (`analysis`) is required to
 * take part, box 2 (`research_corpus`) is optional. A 409 means the text changed meanwhile.
 */
export async function giveConsent(formData: FormData): Promise<void> {
  const result = await apiSend("/me/consent", "POST", {
    text_version: String(formData.get("text_version")),
    analysis: formData.get("analysis") === "on",
    research_corpus: formData.get("research_corpus") === "on",
  });
  if (!result.ok) {
    // With where they were going: a team invitation, or the step they had chosen.
    const query = new URLSearchParams({ error: result.status === 409 ? "version" : "failed" });
    const target = next(formData, "/welcome");
    const play = readPlay(new URLSearchParams(target.split("?")[1]).get("play"));
    if (target.startsWith("/join/")) query.set("next", target);
    else if (play) query.set("play", play);
    redirect(`/welcome?${query}`);
  }
  revalidatePath("/", "layout");
  redirect(next(formData, "/welcome"));
}

/**
 * Erases the player, on their explicit confirmation: the API closes the account at once and the
 * worker deletes their data. Its cookie reset reaches this server, not the browser: drop ours.
 */
export async function eraseMe(): Promise<void> {
  const result = await apiSend("/me/erase", "POST", { confirm: true });
  if (!result.ok) {
    // A team's last owner hands it over first: nothing was erased.
    const owner = result.status === 409 && refusalCode(result) === "owner_must_hand_over";
    redirect(`/settings?erase=${owner ? "owner" : "failed"}#erase`);
  }
  const store = await cookies();
  store.delete(SESSION_COOKIE);
  store.delete(START_COOKIE);
  store.delete(GO_COOKIE);
  revalidatePath("/", "layout");
  redirect("/?erased=1");
}

/** Withdraws the player's consent: the collector stops following their matches, and they leave
 * their teams. */
export async function withdrawConsent(formData: FormData): Promise<void> {
  const result = await apiSend("/me/consent", "POST", {
    text_version: String(formData.get("text_version")),
    analysis: false,
    research_corpus: false,
  });
  // Withdrawing leaves every team: a team's last owner hands it over first, nothing changed.
  if (!result.ok) {
    const owner = result.status === 409 && refusalCode(result) === "owner_must_hand_over";
    redirect(`/settings?withdraw=${owner ? "owner" : "failed"}#consent`);
  }
  revalidatePath("/", "layout");
  redirect("/settings");
}

/**
 * What the habits compare the player with: their level or the one above, the mode (`auto`,
 * `premier` or `faceit`), and a band chosen by hand in each mode (a multiple of 2,500 rating or
 * 250 ELO; empty for the player's own rating or ELO). Every form sends the whole setting. The API
 * refuses a band it does not publish (`band_invalid`, `faceit_band_invalid`), which the settings
 * say.
 */
export async function setHabitSettings(formData: FormData): Promise<void> {
  const field = (name: string) => String(formData.get(name) ?? "");
  const band = (raw: string, width: number): number | null | undefined => {
    if (raw === "") return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 0 && value % width === 0 ? value : undefined;
  };
  const reference = field("reference");
  const mode = field("mode") || "auto";
  const premier = band(field("band"), HABIT_BAND);
  const faceit = band(field("faceit_band"), HABIT_ELO_BAND);
  if (reference !== "level" && reference !== "above") return;
  if (mode !== "auto" && mode !== "premier" && mode !== "faceit") return;
  if (premier === undefined || faceit === undefined) return;
  const result = await apiSend("/me/settings/habits", "PUT", {
    reference,
    band: premier,
    mode,
    faceit_band: faceit,
  });
  revalidatePath("/habits");
  revalidatePath("/settings");
  if (!result.ok) {
    // `band_invalid` for the Premier band, `faceit_band_invalid` for the ELO band: a form also
    // sends the band it keeps, which the API may refuse too, so its code says which.
    const code = result.status === 422 ? refusalCode(result) : undefined;
    const invalid = code === "band_invalid" || code === "faceit_band_invalid";
    redirect(`/settings?habits=${invalid ? code : "failed"}#habits`);
  }
  redirect("/settings?habits=saved#habits");
}

/**
 * Counts the player's statistics in the references by level ("on"), or leaves them out ("off"):
 * the API keeps the choice, and the worker follows it at its next rebuild of the references.
 */
export async function setReferencesSetting(formData: FormData): Promise<void> {
  const count = String(formData.get("count") ?? "");
  if (count !== "on" && count !== "off") return;
  const result = await apiSend("/me/settings/references", "PUT", { opt_out: count === "off" });
  revalidatePath("/settings");
  redirect(result.ok ? "/settings#references" : "/settings?references=failed#references");
}

/** Turns the Discord messages on or off, once the account is linked. */
export async function setDiscordMessages(formData: FormData): Promise<void> {
  const on = String(formData.get("discord") ?? "");
  if (on !== "on" && on !== "off") return;
  const result = await apiSend("/me/notifications", "PUT", {
    discord: on === "on",
    locale: await getLocale(),
  });
  revalidatePath("/", "layout");
  redirect(`/settings${result.ok ? "" : "?notifications=failed"}#notifications`);
}

/** Unlinks the player's Discord account: the API forgets its id and turns the channel off. */
export async function unlinkDiscord(): Promise<void> {
  const result = await apiSend("/me/notifications/discord", "DELETE");
  revalidatePath("/", "layout");
  redirect(`/settings${result.ok ? "" : "?notifications=failed"}#notifications`);
}

export type CodesState = {
  /**
   * What is wrong with each field: the other code, no code at all (both seen here, before Steam
   * is asked), or a code Steam refused.
   */
  fields: Partial<Record<CodeField, CodeIssue | "refused">>;
  error: "consent" | "unavailable" | "failed" | null;
  auth_code: string;
  share_code: string;
};

/**
 * Gives the two codes the collector needs. Their format is checked here as the API checks it,
 * so a 422 from the API is Steam refusing a code. Codes pasted the other way round are put back
 * in place. A wrong field comes back to its input, with what the player typed.
 */
export async function giveCodes(_: CodesState, formData: FormData): Promise<CodesState> {
  const typed = {
    auth_code: String(formData.get("auth_code") ?? "").trim(),
    share_code: String(formData.get("share_code") ?? "").trim(),
  };
  const placed = placeCodes(typed.auth_code, typed.share_code);
  if (placed.auth_code === null || placed.share_code === null) {
    const fields: CodesState["fields"] = {};
    for (const field of ["auth_code", "share_code"] as const) {
      if (placed[field] === null) fields[field] = codeIssue(field, typed[field]) ?? "format";
    }
    return { fields, error: null, ...typed };
  }
  const result = await apiSend("/me/source", "PUT", placed);
  if (!result.ok) {
    const field = refusedField(result);
    if (field === "auth_code" || field === "share_code") {
      return { fields: { [field]: "refused" }, error: null, ...typed };
    }
    const error =
      result.status === 409
        ? "consent"
        : result.status === 503 || result.status === 429 // too many checks: later, as well
          ? "unavailable"
          : "failed";
    return { fields: {}, error, ...typed };
  }
  revalidatePath("/", "layout");
  redirect(next(formData, "/"));
}
