// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronDown, ExternalLink, LogIn, Play } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { setLocale } from "@/app/actions";
import { LogoHorizontal } from "@/components/brand/logo";
import { Choice } from "@/components/choice";
import { LandingSample } from "@/components/landing-sample";
import { buttonVariants } from "@/components/ui/button";
import { LOCALES, type Locale, pickTheme, THEME_COOKIE, type Theme } from "@/i18n/locale";
import type { Signup } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { betaNote, SHOTS, type ShotName, shotSources } from "@/lib/landing";

const GITHUB = "https://github.com/untraded/untraded";
const FAQ = ["free", "modes", "faceit", "steam", "cheat", "rating", "selfhost"] as const;

/** The ways matches come in, one per mode the visitor plays. */
const WAYS = ["premier", "faceit", "files"] as const;

/** A screenshot in the visitor's language and theme: the browser downloads that one alone. */
function Shot({
  name,
  alt,
  locale,
  theme,
}: {
  name: ShotName;
  alt: string;
  locale: Locale;
  theme: Theme;
}) {
  const { src, dark } = shotSources(name, locale, theme);
  return (
    <picture>
      {dark && <source srcSet={dark} media="(prefers-color-scheme: dark)" />}
      <img
        src={src}
        alt={alt}
        width={SHOTS[name].width}
        height={SHOTS[name].height[locale]}
        loading="lazy"
        decoding="async"
        className="h-auto w-full rounded-md border border-border bg-card"
      />
    </picture>
  );
}

function Feature({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <h3 className="font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground">{text}</p>
      {children}
    </article>
  );
}

/**
 * The home page of a visitor who is not signed in: what they get (an example priority with its
 * rounds), where their matches come from, how to check the advice (screenshots of the mock API),
 * what happens to the data, a short FAQ, and the ways in: the read-only demo, signing in with
 * Steam, Discord.
 */
export async function Landing({
  status,
  discord,
  demo,
  signup,
  toFaceit,
}: {
  /** Sign-in notices and errors, and the invitation request when it applies. */
  status: ReactNode;
  discord: string | null;
  /** Whether this instance opens a demo (`UNTRADED_DEMO_STEAM_ID`): its button, else none. */
  demo: boolean;
  /** How a newcomer gets in (`UNTRADED_SIGNUP`): the sign-in button and the beta note say it. */
  signup: Signup;
  /** Come by `/faceit`, where the next step is signing in: that button leads, not the demo's. */
  toFaceit: boolean;
}) {
  const open = signup.mode === "open";
  const joins = open && !signup.full;
  const t = await getTranslations("landing");
  const home = await getTranslations("home");
  const settings = await getTranslations("settings");
  const locale = (await getLocale()) as Locale;
  const theme = pickTheme((await cookies()).get(THEME_COOKIE)?.value);
  const demoWay = demo && (
    <a
      key="demo"
      href={`${PUBLIC_API_PATH}/auth/demo`}
      className={cn(buttonVariants({ variant: toFaceit ? "outline" : "default" }), "gap-1.5")}
    >
      <Play aria-hidden="true" />
      {t("demo")}
    </a>
  );
  const steamWay = (
    <a
      key="steam"
      href={`${PUBLIC_API_PATH}/auth/steam`}
      className={cn(
        buttonVariants({ variant: demo && !toFaceit ? "outline" : "default" }),
        "gap-1.5",
      )}
    >
      <LogIn aria-hidden="true" />
      {/* The longer words do not fit a phone; the note under the buttons says it there. */}
      {joins ? (
        <>
          <span className="sm:hidden">{home("signIn")}</span>
          <span className="max-sm:hidden">{home("signInJoin")}</span>
        </>
      ) : (
        home("signIn")
      )}
    </a>
  );
  const actions = (
    <div className="flex flex-wrap items-center gap-2.5">
      {toFaceit ? [steamWay, demoWay] : [demoWay, steamWay]}
      {discord && (
        <a
          href={discord}
          rel="noopener noreferrer"
          target="_blank"
          className="inline-flex h-9 items-center gap-1 px-2 text-sm text-link underline underline-offset-3"
        >
          {home("discordLink")}
          <ExternalLink aria-hidden="true" className="size-3.5" />
        </a>
      )}
    </div>
  );
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-12 pb-10 sm:gap-16">
      <header className="flex items-center justify-between gap-4">
        <LogoHorizontal className="h-6 w-auto" />
        <span className="sr-only">Untraded</span>
        <Choice
          action={setLocale}
          name="locale"
          label={settings("language")}
          value={locale}
          options={LOCALES.map((code) => ({ value: code, label: settings(`languages.${code}`) }))}
        />
      </header>

      <section className="grid grid-cols-[minmax(0,1fr)] items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] lg:gap-10">
        <div className="flex flex-col gap-4 sm:gap-5">
          <h1 className="text-[1.75rem] leading-tight font-semibold tracking-tight text-balance sm:text-4xl">
            {t("title")}
          </h1>
          <p className="max-w-prose text-muted-foreground">{t("lead")}</p>
          {status}
          {actions}
          <div className="flex max-w-prose flex-col gap-1 text-xs text-muted-foreground">
            <p>{t("steamSafe")}</p>
            <p>{t(betaNote(signup, demo))}</p>
          </div>
        </div>
        <LandingSample locale={locale} />
      </section>

      <section aria-labelledby="ways" className="flex flex-col gap-4">
        <h2 id="ways" className="text-xl font-semibold">
          {t("ways.title")}
        </h2>
        <ul className="grid divide-y divide-border rounded-lg border border-border bg-card md:grid-cols-3 md:divide-x md:divide-y-0">
          {WAYS.map((way) => (
            <li key={way} className="flex flex-col gap-1 p-4">
              <h3 className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-medium text-muted-foreground">
                {t(`ways.${way}`)}{" "}
                <span className="text-base font-semibold text-foreground">
                  {t(`ways.${way}How`)}
                </span>
              </h3>
              <p className="text-sm text-muted-foreground">{t(`ways.${way}Text`)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="what" className="flex flex-col gap-4">
        <h2 id="what" className="text-xl font-semibold">
          {t("what.title")}
        </h2>
        <div className="grid items-start gap-4 md:grid-cols-2">
          <Feature title={t("what.viewer")} text={t("what.viewerText")}>
            <Shot name="viewer" alt={t("shots.viewer")} locale={locale} theme={theme} />
          </Feature>
          <div className="grid gap-4">
            <Feature title={t("what.rating")} text={t("what.ratingText")}>
              <Shot name="rating" alt={t("shots.rating")} locale={locale} theme={theme} />
            </Feature>
            <Feature title={t("what.formulas")} text={t("what.formulasText")}>
              <Link href="/formulas" className="text-sm text-link underline underline-offset-3">
                {t("what.formulasLink")}
              </Link>
            </Feature>
          </div>
        </div>
      </section>

      <section aria-labelledby="data" className="flex flex-col gap-4">
        <h2 id="data" className="text-xl font-semibold">
          {t("data.title")}
        </h2>
        <ul className="grid gap-4 md:grid-cols-3">
          {(["private", "erase", "open"] as const).map((item) => (
            <li key={item} className="flex flex-col gap-1.5">
              <h3 className="font-semibold">{t(`data.${item}`)}</h3>
              <p className="text-sm text-muted-foreground">{t(`data.${item}Text`)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="faq" className="flex flex-col gap-3">
        <h2 id="faq" className="text-xl font-semibold">
          {t("faq.title")}
        </h2>
        <div className="flex flex-col gap-2">
          {FAQ.map((item) => (
            <details key={item} className="group rounded-lg border border-border bg-card">
              <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-lg px-4 py-3 font-medium hover:bg-muted [&::-webkit-details-marker]:hidden">
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 -rotate-90 text-muted-foreground transition-transform group-open:rotate-0"
                />
                {t(`faq.${item}`)}
              </summary>
              <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
                {t(item === "free" && open ? "faq.freeAnswerOpen" : `faq.${item}Answer`)}
              </p>
            </details>
          ))}
        </div>
      </section>

      <section className="flex flex-col items-start gap-4 rounded-lg border border-border bg-card p-6">
        <h2 className="text-xl font-semibold">{t("end.title")}</h2>
        {demo && <p className="text-sm text-muted-foreground">{t("end.text")}</p>}
        {actions}
      </section>

      <footer className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>{t("footer")}</span>
        <span lang="en" className="italic">
          Never die untraded.
        </span>
        <a
          href={GITHUB}
          rel="noopener noreferrer"
          target="_blank"
          className="underline underline-offset-3"
        >
          GitHub
        </a>
      </footer>
    </div>
  );
}
