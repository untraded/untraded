// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { getSignup } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { signupLink } from "@/lib/signup";

/** On every page of the public demo: what it is, and how to get a real account (signing in with
 * Steam: it joins an open beta; a player it does not let in can ask for a place there). */
export async function DemoBanner() {
  const [t, signup] = await Promise.all([getTranslations("demo"), getSignup()]);
  return (
    <p
      role="note"
      className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-dashed border-border bg-card px-3.5 py-2.5 text-[0.8125rem]"
    >
      <span className="font-semibold">{t("banner")}</span>
      <a
        href={`${PUBLIC_API_PATH}/auth/steam`}
        className="ml-auto text-link underline underline-offset-3"
      >
        {t(signupLink(signup))}
      </a>
    </p>
  );
}
