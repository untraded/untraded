// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CountVisit } from "@/components/count-visit";
import { Dashboard } from "@/components/dashboard";
import { Landing } from "@/components/landing";
import { buttonVariants } from "@/components/ui/button";
import { pickTone, SPACE_COOKIE, START_COOKIE, TONE_COOKIE } from "@/i18n/locale";
import { getMe, getSignup, PUBLIC_API_PATH } from "@/lib/api";
import { GO_COOKIE, waitsForFaceit } from "@/lib/go";
import { onboardingStep, readStart, sendsToWelcome } from "@/lib/onboarding";
import { publicPage } from "@/lib/search-engines";
import { demoEnabled, discordUrl } from "@/lib/site";
import { rememberedTeam } from "@/lib/space";
import { findArrivals } from "@/lib/start";
import { teamHref, teamsOf } from "@/lib/teams";

/** Signed out, the page is what a shared link shows: its promise, in the title too. A player's own
 * home keeps the site's name alone. */
export async function generateMetadata(): Promise<Metadata> {
  if (await getMe().catch(() => null)) return {};
  const t = await getTranslations("landing");
  return { title: { absolute: `Untraded · ${t("title")}` }, ...publicPage("/") };
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ signin?: string; erased?: string; space?: string }>;
}) {
  const me = await getMe();
  if (me) {
    const [{ space }, store] = await Promise.all([searchParams, cookies()]);
    // The consent first: nothing works without it.
    if (onboardingStep(me) === "consent") redirect("/welcome");
    // Back to the team last opened (after signing in, or from the logo), unless the player chose
    // their own space in the switch (`?space=personal`).
    const teams = teamsOf(me).map((w) => w.slug);
    const team =
      space === "personal" ? null : rememberedTeam(store.get(SPACE_COOKIE)?.value, teams);
    if (team && !me.demo) redirect(teamHref(team));
    // A new player says where they play, once. What they already have is asked only when it would
    // decide: for anyone else, the page does not wait for it.
    const start = readStart(store.get(START_COOKIE)?.value);
    const known = { start, teams: teams.length };
    if (
      sendsToWelcome(me, { ...known, arrivals: false }) &&
      sendsToWelcome(me, { ...known, arrivals: await findArrivals() })
    ) {
      redirect("/welcome");
    }
    return <Dashboard me={me} tone={pickTone(store.get(TONE_COOKIE)?.value)} start={start} />;
  }
  const [t, { signin, erased }, signup, store] = await Promise.all([
    getTranslations("home"),
    searchParams,
    getSignup(),
    cookies(),
  ]);
  // Not let in: not invited, or (open sign-up) the beta is full. Either way, they may ask.
  const refused = signin === "not_invited" || signin === "full";
  const problem =
    signin === "not_invited"
      ? t("notInvited")
      : signin === "full"
        ? t("full")
        : signin === "failed"
          ? t("failed")
          : signin === "request_expired"
            ? t("requestExpired")
            : null;
  const notice = signin === "requested" ? t("requested") : erased && !problem ? t("erased") : null;
  // Come by `/faceit`: signing in goes on there. Not said to who was not let in.
  const toFaceit =
    waitsForFaceit(store.get(GO_COOKIE)?.value) && !refused && signin !== "requested" && !erased;
  const discord = discordUrl();
  const status = (
    <>
      {toFaceit && (
        <p role="status" className="rounded border border-border bg-card px-4 py-3 text-sm">
          {t("toFaceit")}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded border border-border bg-card px-4 py-3 text-sm">
          {notice}
        </p>
      )}
      {problem && (
        <p role="alert" className="rounded border border-loss/40 bg-loss/10 px-4 py-3 text-sm">
          {problem}
        </p>
      )}
      {refused && (
        // A plain form: the API records the request with its signed cookie, then comes back here.
        <form
          method="post"
          action={`${PUBLIC_API_PATH}/auth/invitation-request`}
          className="flex flex-col items-start gap-2"
        >
          <button type="submit" className={buttonVariants()}>
            {t(signin === "full" ? "requestPlace" : "requestInvite")}
          </button>
          <p className="max-w-md text-xs text-muted-foreground">
            {t(signin === "full" ? "requestPlaceLead" : "requestLead")}
          </p>
        </form>
      )}
    </>
  );
  return (
    <>
      <Landing
        status={status}
        discord={discord}
        demo={demoEnabled()}
        signup={signup}
        toFaceit={toFaceit}
      />
      {/* Back from Steam, from a request or from an erasure is the same visit going on. */}
      {signup.counted && !signin && !erased && <CountVisit />}
    </>
  );
}
