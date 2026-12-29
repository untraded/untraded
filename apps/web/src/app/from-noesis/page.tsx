// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { LogIn, Play } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { type ReactNode, Suspense } from "react";
import { setLocale } from "@/app/actions";
import { LogoHorizontal } from "@/components/brand/logo";
import { Choice } from "@/components/choice";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { LOCALES } from "@/i18n/locale";
import { getMe, getSignup, PUBLIC_API_PATH } from "@/lib/api";
import { cn } from "@/lib/cn";
import { betaNote } from "@/lib/landing";
import { noesisClosed, noesisPageEnabled } from "@/lib/noesis";
import { publicPage } from "@/lib/search-engines";
import { demoEnabled, discordUrl } from "@/lib/site";

const GITHUB = "https://github.com/untraded/untraded";

/** The share image comes from the root (`app/opengraph-image.png`). */
export async function generateMetadata(): Promise<Metadata> {
  if (!noesisPageEnabled()) return {};
  const t = await getTranslations("comingFrom");
  return { title: t("title"), description: t("description"), ...publicPage("/from-noesis") };
}

const TITLE =
  "text-[clamp(1.875rem,6cqw,3.125rem)] leading-[1.05] font-bold tracking-[-0.035em] text-balance";

function external(href: string) {
  return (chunks: ReactNode) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-link underline underline-offset-3"
    >
      {chunks}
    </a>
  );
}

function Bullets({ items }: { items: { key: string; text: ReactNode }[] }) {
  return (
    <ul className="flex list-disc flex-col gap-1.5 pl-4 text-sm leading-relaxed marker:text-muted-foreground">
      {items.map(({ key, text }) => (
        <li key={key}>{text}</li>
      ))}
    </ul>
  );
}

/**
 * For players who leave Noesis, a demo review tool that announced its end for 31 December 2026:
 * what to save first, then what Untraded does today and what it does not, then the ways in: the
 * demo account first, then signing in with Steam. Public, and served only where
 * `UNTRADED_NOESIS_PAGE` is on.
 */
export default async function FromNoesis() {
  // Before anything is sent: a closed page answers 404, which a `loading.tsx` would turn into 200.
  if (!noesisPageEnabled()) notFound();
  return (
    <Suspense fallback={<Waiting />}>
      <Guide />
    </Suspense>
  );
}

/** The page while it is put together: its title, then the first panel's place. */
async function Waiting() {
  const t = await getTranslations("comingFrom");
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-9 pb-10">
      <h1 className={TITLE}>{t("title")}</h1>
      <Loading>
        <PanelSkeleton aside={null}>
          {slots(5).map((i) => (
            <SkeletonLine key={i} width="w-full max-w-prose" />
          ))}
        </PanelSkeleton>
      </Loading>
    </div>
  );
}

async function Guide() {
  const [me, signup, locale, timeZone, t, landing, home, settings] = await Promise.all([
    getMe(),
    getSignup(),
    getLocale(),
    getTimeZone(),
    getTranslations("comingFrom"),
    getTranslations("landing"),
    getTranslations("home"),
    getTranslations("settings"),
  ]);
  const closed = noesisClosed(new Date(), timeZone);
  const demo = demoEnabled();
  const joins = signup.mode === "open" && !signup.full;
  const note = betaNote(signup, demo);
  const discord = discordUrl();
  const steps = [
    { key: "demos", title: t("save.demos"), text: t("save.demosText") },
    closed
      ? { key: "notes", title: t("save.notesAfter"), text: t("save.notesAfterText") }
      : { key: "notes", title: t("save.notes"), text: t("save.notesText") },
  ];
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-9 pb-10">
      {/* Signed in, the frame has the logo, and the settings the language. */}
      {!me && (
        <header className="mb-2 flex items-center justify-between gap-4">
          <Link href="/" aria-label="Untraded" className="flex h-8 items-center">
            <LogoHorizontal className="h-6 w-auto" />
          </Link>
          <Choice
            action={setLocale}
            name="locale"
            label={settings("language")}
            value={locale}
            options={LOCALES.map((code) => ({ value: code, label: settings(`languages.${code}`) }))}
          />
        </header>
      )}

      <div className="flex flex-col gap-3">
        <h1 className={TITLE}>{t("title")}</h1>
        <p className="max-w-prose text-muted-foreground">{t(closed ? "leadAfter" : "lead")}</p>
      </div>

      <Panel title={t(closed ? "save.titleAfter" : "save.title")}>
        <ol className="flex list-decimal flex-col gap-3 pl-5 marker:font-semibold marker:text-muted-foreground">
          {steps.map((step) => (
            <li key={step.key} className="pl-1">
              <h3 className="font-semibold">{step.title}</h3>
              <p className="text-sm text-muted-foreground">{step.text}</p>
            </li>
          ))}
        </ol>
      </Panel>

      <Panel
        title={t("have.title")}
        bodyClassName="grid grid-cols-1 gap-x-14 gap-y-5 md:grid-cols-2"
      >
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">{t("have.now")}</h3>
          <Bullets
            items={[
              { key: "viewer", text: t("have.viewer") },
              { key: "priorities", text: t("have.priorities") },
              {
                key: "formulas",
                text: t.rich("have.formulas", {
                  link: (chunks) => (
                    <Link href="/formulas" className="text-link underline underline-offset-3">
                      {chunks}
                    </Link>
                  ),
                }),
              },
              { key: "code", text: t.rich("have.code", { link: external(GITHUB) }) },
            ]}
          />
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">{t("have.team")}</h3>
          <Bullets
            items={(["rounds", "overlay", "comments", "stratbook"] as const).map((key) => ({
              key,
              text: t(`have.${key}`),
            }))}
          />
          <p className="text-sm text-muted-foreground">{t("have.teamNote")}</p>
          {/* Only beside the demo's button, below. */}
          {demo && !me && <p className="text-sm">{t("have.teamDemo")}</p>}
        </div>
      </Panel>

      <Panel title={t("missing.title")}>
        <Bullets
          items={(["board", "opponents", "history", "csgo", "share"] as const).map((key) => ({
            key,
            text: t(`missing.${key}`),
          }))}
        />
      </Panel>

      {discord && <p className="max-w-prose">{t.rich("discord", { link: external(discord) })}</p>}

      {!me && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {demo && (
              <a href={`${PUBLIC_API_PATH}/auth/demo`} className={cn(buttonVariants(), "gap-1.5")}>
                <Play aria-hidden="true" />
                {t("demo")}
              </a>
            )}
            {/* As on the landing page: the longer words do not fit a phone, the note says it there. */}
            <a
              href={`${PUBLIC_API_PATH}/auth/steam`}
              className={cn(buttonVariants({ variant: demo ? "outline" : "default" }), "gap-1.5")}
            >
              <LogIn aria-hidden="true" />
              {joins ? (
                <>
                  <span className="sm:hidden">{home("signIn")}</span>
                  <span className="max-sm:hidden">{home("signInJoin")}</span>
                </>
              ) : (
                home("signIn")
              )}
            </a>
            <Link
              href="/"
              className="inline-flex h-9 items-center text-sm text-link underline underline-offset-3"
            >
              {t("home")}
            </Link>
          </div>
          {note && <p className="max-w-prose text-sm text-muted-foreground">{landing(note)}</p>}
        </div>
      )}

      <p className="border-t border-border pt-4 text-xs text-muted-foreground">
        {t("notAffiliated")}
      </p>
    </div>
  );
}
