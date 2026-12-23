// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Play } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { setLocale } from "@/app/actions";
import { LogoHorizontal } from "@/components/brand/logo";
import { Choice } from "@/components/choice";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { LOCALES } from "@/i18n/locale";
import { getMe, getSignup, PUBLIC_API_PATH } from "@/lib/api";
import { cn } from "@/lib/cn";
import { betaNote } from "@/lib/landing";
import { noesisClosed, noesisPageEnabled } from "@/lib/noesis";
import { demoEnabled, discordUrl } from "@/lib/site";

const GITHUB = "https://github.com/untraded/untraded";
const NOESIS_PRIVACY = "https://www.noesis.gg/privacy/";

/** The share image comes from the root (`app/opengraph-image.png`). */
export async function generateMetadata(): Promise<Metadata> {
  if (!noesisPageEnabled()) return {};
  const t = await getTranslations("comingFrom");
  return { title: t("title"), description: t("description") };
}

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
 * what to save first, then what Untraded does today and what it does not. Public, and served only
 * where `UNTRADED_NOESIS_PAGE` is on.
 */
export default async function FromNoesis() {
  if (!noesisPageEnabled()) notFound();
  const [me, signup, locale, timeZone, t, landing, settings] = await Promise.all([
    getMe(),
    getSignup(),
    getLocale(),
    getTimeZone(),
    getTranslations("comingFrom"),
    getTranslations("landing"),
    getTranslations("settings"),
  ]);
  const closed = noesisClosed(new Date(), timeZone);
  const demo = demoEnabled();
  const discord = discordUrl();
  const steps = [
    { key: "demos", title: t("save.demos"), text: t("save.demosText") },
    closed
      ? { key: "notes", title: t("save.notesAfter"), text: t("save.notesAfterText") }
      : { key: "notes", title: t("save.notes"), text: t("save.notesText") },
    // Once Noesis is closed, nobody may answer, and its page may be gone.
    ...(closed
      ? []
      : [
          {
            key: "data",
            title: t("save.data"),
            text: t.rich("save.dataText", { link: external(NOESIS_PRIVACY) }),
          },
        ]),
  ];
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-10">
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
        <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight text-balance sm:text-4xl">
          {t("title")}
        </h1>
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

      <Panel title={t("have.title")} bodyClassName="grid gap-x-8 gap-y-5 md:grid-cols-2">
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
        </div>
      </Panel>

      <Panel title={t("missing.title")}>
        <Bullets
          items={(["board", "opponents", "csgo", "share", "overlay"] as const).map((key) => ({
            key,
            text: t(`missing.${key}`),
          }))}
        />
      </Panel>

      {discord && (
        <p className="max-w-prose text-sm">{t.rich("discord", { link: external(discord) })}</p>
      )}

      {!me && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {demo && (
              <a href={`${PUBLIC_API_PATH}/auth/demo`} className={cn(buttonVariants(), "gap-1.5")}>
                <Play aria-hidden="true" />
                {landing("demo")}
              </a>
            )}
            <Link href="/" className={buttonVariants({ variant: demo ? "outline" : "default" })}>
              {t("home")}
            </Link>
          </div>
          <p className="max-w-prose text-xs text-muted-foreground">
            {landing(betaNote(signup, demo))}
          </p>
        </div>
      )}

      <p className="border-t border-border pt-4 text-xs text-muted-foreground">
        {t("notAffiliated")}
      </p>
    </div>
  );
}
