// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { getSignup } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { GO_COOKIE, waitsForFaceit } from "@/lib/go";
import { HIT } from "@/lib/hit";
import { signupLink } from "@/lib/signup";

/** On every page of the public demo: what it is, and how to get a real account (signing in with
 * Steam: it joins an open beta; a player it does not let in can ask for a place there), and that
 * `/faceit`, opened from here, goes on after that. */
export async function DemoBanner() {
  const [t, home, signup, store] = await Promise.all([
    getTranslations("demo"),
    getTranslations("home"),
    getSignup(),
    cookies(),
  ]);
  return (
    <p
      role="note"
      data-demo-banner
      // A strip at the top of the content area, as `ContextBar`: what follows takes back the same
      // space as it does under the area's own padding.
      className="mx-[calc(50%-50cqw)] -mt-6 mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-[calc(50cqw-50%)] py-2.5 text-[0.8125rem] md:-mt-8 md:mb-8"
    >
      <span className="font-semibold">{t("banner")}</span>
      <a
        href={`${PUBLIC_API_PATH}/auth/steam`}
        className={cn("ml-auto text-link underline underline-offset-3", HIT)}
      >
        {t(signupLink(signup))}
      </a>
      {waitsForFaceit(store.get(GO_COOKIE)?.value) && (
        <span className="basis-full">{home("toFaceit")}</span>
      )}
    </p>
  );
}
