// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { CircleCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { getMe } from "@/lib/api";
import { cn } from "@/lib/cn";
import { teamEntry } from "@/lib/team-agreement";
import { teamsOf } from "@/lib/teams";

type Params = { searchParams: Promise<{ done?: string }> };

/** What just happened to a team: its member left it, or its owner deleted it. */
const DONE = ["left", "deleted"] as const;

export async function generateMetadata({ searchParams }: Params): Promise<Metadata> {
  const { done } = await searchParams;
  const gone = DONE.find((d) => d === done);
  if (!gone) return {};
  return { title: (await getTranslations("teams"))(`gone.${gone}.title`) };
}

/**
 * `/teams` alone is no page: the player's first team (as `/me` lists them, by name), or their
 * home when they have none or are signed out. After leaving or deleting a team, it says that it is
 * done and what stays, before their own space, which may ask them something else first (the beta's
 * text, once it changed).
 */
export default async function Teams({ searchParams }: Params) {
  const [me, { done }] = await Promise.all([getMe(), searchParams]);
  if (!me) redirect("/");
  const gone = DONE.find((d) => d === done);
  if (!gone) {
    const first = teamsOf(me)[0];
    redirect(first ? teamEntry(first) : "/");
  }
  const t = await getTranslations("teams");
  return (
    <section className="mx-auto max-w-xl py-6">
      <Panel title={t(`gone.${gone}.title`)} bodyClassName="flex flex-col gap-3">
        <p role="status" className="flex items-start gap-2 text-[0.9375rem]">
          <CircleCheck aria-hidden="true" className="mt-1 size-4 shrink-0 text-win" />
          {t(`gone.${gone}.text`)}
        </p>
        <Link href="/?space=personal" className={cn(buttonVariants(), "w-fit")}>
          {t("gone.home")}
        </Link>
      </Panel>
    </section>
  );
}
