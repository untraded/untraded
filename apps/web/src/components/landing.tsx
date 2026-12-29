// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronDown, ExternalLink, LogIn, Play } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { CSSProperties, ReactNode } from "react";
import { setLocale } from "@/app/actions";
import { LogoHorizontal } from "@/components/brand/logo";
import { Choice } from "@/components/choice";
import { Climate } from "@/components/climate";
import { LandingModel } from "@/components/landing-model";
import { LandingSample } from "@/components/landing-sample";
import { ReliefStill } from "@/components/relief/relief-still";
import { Shape } from "@/components/replay/shapes";
import { buttonVariants } from "@/components/ui/button";
import { LOCALES, type Locale, pickTheme, THEME_COOKIE } from "@/i18n/locale";
import type { Signup } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { mapName } from "@/lib/format";
import { betaNote, freeAnswer, HERO } from "@/lib/landing";
import { stageVars } from "@/lib/relief/palette";

const GITHUB = "https://github.com/untraded/untraded";
const FAQ = ["free", "modes", "faceit", "steam", "cheat", "rating", "selfhost"] as const;

/** The ways matches come in, one per mode the visitor plays. */
const WAYS = ["premier", "faceit", "files"] as const;
const WHAT = ["viewer", "rating", "formulas"] as const;

/** The page's own width: every part starts at the same edge. */
const PAGE = "mx-auto w-full max-w-[80rem] px-4 md:px-8";
/** The first screen from a laptop on: the words, then the picture in all the room they leave, up to
 * the window's edge. `--edge`: from the window to `PAGE`'s text; `--words`: the words' column;
 * `--bleed`: what is left beside the picture on a very wide window. The picture never goes under
 * the words, even when the camera moves in it. */
const FIRST =
  "lg:[--edge:max(2rem,50cqw-38rem)] lg:[--words:min(31rem,34.5cqw)] lg:[--bleed:max(0px,50cqw-60rem)]";
const PICTURE =
  "lg:absolute lg:top-1/2 lg:right-(--bleed) lg:w-[min(100cqw-var(--bleed)-var(--edge)-var(--words)-0.5rem,72rem,112svh)] lg:-translate-y-1/2";
/** On two lines where the words' column is narrower than the button, never over the picture. */
const BIG =
  "h-auto min-h-11 max-w-full gap-1.5 px-5 py-2 text-base whitespace-normal lg:min-h-12 pointer-coarse:h-auto";
/** Three short texts side by side, each under a rule. */
const THREE = "grid gap-x-10 gap-y-6 md:grid-cols-3";
const ITEM = "flex flex-col gap-1.5 border-t border-border pt-3";

function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5">
      <h2 id={id} className="text-2xl leading-tight font-bold tracking-[-0.025em]">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The answer over the still picture, as the model draws it: the line from the player who dies to
 * their closest teammate, both names and the distance. */
function Answer({ you }: { you: string }) {
  const { at, mateAt, mate, metres } = HERO;
  const place = ([x, y]: readonly [number, number]) => ({ left: `${x}%`, top: `${y}%` });
  const square = "absolute size-8 -translate-1/2 border-[6px] border-(--rl-ink)";
  const name =
    "absolute inline-flex items-center gap-1.5 px-2 py-0.5 text-[0.9375rem] font-semibold whitespace-nowrap";
  return (
    <div
      aria-hidden="true"
      className="absolute inset-0"
      style={stageVars(HERO.map) as CSSProperties}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="absolute inset-0 size-full"
      >
        <path
          d={`M${at.join(" ")}L${mateAt.join(" ")}`}
          className="stroke-(--rl-ink)"
          strokeWidth="4"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span className={cn(square, "bg-(--rl-ground)")} style={place(at)} />
      <span className={cn(square, "bg-(--rl-ink)")} style={place(mateAt)} />
      <span className={cn(name, "mt-5 ml-3 bg-(--rl-ink) text-(--rl-ground)")} style={place(at)}>
        <Shape of="CT" className="bg-current" />
        {you}
      </span>
      <span
        className={cn(name, "-mt-12 ml-3 bg-(--rl-ground)/82 text-(--rl-ink)")}
        style={place(mateAt)}
      >
        <Shape of="CT" className="bg-(--rl-ct)" />
        {mate}
      </span>
      <span
        className="absolute ml-4 -translate-y-1/2 text-[clamp(1.75rem,9cqw,3.25rem)] leading-none font-bold tracking-tighter whitespace-nowrap text-(--rl-ink) tabular-nums [text-shadow:0_0_4px_var(--rl-ground),0_0_14px_var(--rl-ground)]"
        style={place([(at[0] + mateAt[0]) / 2, (at[1] + mateAt[1]) / 2])}
      >
        {metres}&nbsp;m
      </span>
    </div>
  );
}

/**
 * The home page of a visitor who is not signed in. The first screen says what the site does and
 * shows it: one death of a real round on the model, the line to the closest teammate. Then an
 * example priority with its rounds, where their matches come from, how to check the advice, what
 * happens to the data, a short FAQ, and the ways in: the read-only demo, signing in with Steam,
 * Discord. All of it reads without a script.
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
  const joins = signup.mode === "open" && !signup.full;
  const note = betaNote(signup, demo);
  const t = await getTranslations("landing");
  const home = await getTranslations("home");
  const settings = await getTranslations("settings");
  const locale = (await getLocale()) as Locale;
  const theme = pickTheme((await cookies()).get(THEME_COOKIE)?.value);
  const demoWay = demo && (
    <a
      key="demo"
      href={`${PUBLIC_API_PATH}/auth/demo`}
      className={cn(buttonVariants({ variant: toFaceit ? "outline" : "default" }), BIG)}
    >
      <Play aria-hidden="true" />
      {t("demo")}
    </a>
  );
  const steamWay = (
    <a
      key="steam"
      href={`${PUBLIC_API_PATH}/auth/steam`}
      className={cn(buttonVariants({ variant: demo && !toFaceit ? "outline" : "default" }), BIG)}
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
  /** The ways in: the first ones on a phone's first screen, the Discord with the last. */
  const actions = (last: boolean) => (
    <div className="flex flex-wrap items-center gap-2.5">
      {toFaceit ? [steamWay, demoWay] : [demoWay, steamWay]}
      {discord && (
        <a
          href={discord}
          rel="noopener noreferrer"
          target="_blank"
          className={cn(
            "inline-flex h-11 items-center gap-1 px-2 text-link underline underline-offset-3",
            !last && "max-lg:hidden",
          )}
        >
          {home("discordLink")}
          <ExternalLink aria-hidden="true" className="size-3.5" />
        </a>
      )}
    </div>
  );
  // As `auth.py` does it: Steam's own page takes the password. What the site gets is in the FAQ.
  const steam = <p className="max-w-prose text-sm text-muted-foreground">{t("steamSafe")}</p>;
  const answer = t("model.answer", { metres: HERO.metres });
  return (
    // Its own frame, the width of the window: the first screen goes to its edges.
    <div className="@container absolute inset-x-0 top-0 overflow-x-clip">
      <Climate map={HERO.map} full />
      <section
        className={cn(FIRST, "relative isolate lg:flex lg:min-h-[min(100svh,60rem)] lg:flex-col")}
      >
        <header
          className={cn(PAGE, "relative z-10 flex items-center justify-between gap-4 py-3 lg:py-6")}
        >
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
        <div className={cn(PAGE, "pointer-events-none relative z-10 lg:my-auto lg:pb-16")}>
          <div className="pointer-events-auto flex flex-col gap-4 lg:max-w-(--words) lg:gap-6">
            <h1 className="text-[clamp(2.375rem,11.7cqw,3.75rem)] leading-none font-bold tracking-[-0.045em] text-balance lg:text-[clamp(3.5rem,5.8cqw,5.25rem)]">
              {t("title")}
            </h1>
            <p className="max-w-prose text-[1.0625rem] leading-snug text-pretty lg:text-lg xl:text-xl">
              {t("lead")}
            </p>
            {/* What the name means, and what "to trade" does: everything after it rests on it. */}
            <p className="max-w-prose leading-snug text-pretty">
              {t.rich("trade", {
                b: (name) => (
                  <strong lang="en" className="font-semibold">
                    {name}
                  </strong>
                ),
              })}
            </p>
            {status}
            {actions(false)}
            {steam}
            {note && <p className="max-w-prose text-sm text-muted-foreground">{t(note)}</p>}
          </div>
        </div>
        <figure className={cn(PICTURE, "relative -z-10 max-lg:-mt-10")}>
          <LandingModel
            theme={theme}
            words={{
              label: answer,
              you: t("model.you"),
              play: t("model.play"),
              pause: t("model.pause"),
            }}
            caption={
              <>
                {answer}{" "}
                {t("model.outcome", { killer: HERO.killer, mine: HERO.mine, theirs: HERO.theirs })}{" "}
                <span className="block text-muted-foreground">
                  {t("model.real", { round: HERO.round, map: mapName(HERO.map) })}
                </span>
              </>
            }
          >
            <ReliefStill map={HERO.map} theme={theme} />
            <Answer you={t("model.you")} />
          </LandingModel>
        </figure>
      </section>

      <div className={cn(PAGE, "flex flex-col gap-14 pt-14 pb-10 lg:gap-20 lg:pt-20")}>
        <section
          aria-labelledby="proof"
          className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,34rem)] lg:gap-14"
        >
          <div className="flex flex-col gap-3">
            <h2
              id="proof"
              className="text-[1.75rem] leading-[1.05] font-bold tracking-[-0.035em] lg:text-[2.5rem]"
            >
              {t("proofTitle")}
            </h2>
            <p className="max-w-prose text-[1.0625rem] leading-snug">{t("proofText")}</p>
          </div>
          <LandingSample locale={locale} />
        </section>

        <Part id="ways" title={t("ways.title")}>
          <ul className={THREE}>
            {WAYS.map((way) => (
              <li key={way} className={ITEM}>
                <h3 className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-medium text-muted-foreground">
                  {t(`ways.${way}`)}{" "}
                  <span className="text-[1.0625rem] font-semibold text-foreground">
                    {t(`ways.${way}How`)}
                  </span>
                </h3>
                <p className="text-sm text-muted-foreground">{t(`ways.${way}Text`)}</p>
              </li>
            ))}
          </ul>
        </Part>

        <Part id="what" title={t("what.title")}>
          <ul className={THREE}>
            {WHAT.map((item) => (
              <li key={item} className={ITEM}>
                <h3 className="text-[1.0625rem] font-semibold">{t(`what.${item}`)}</h3>
                <p className="text-sm text-muted-foreground">{t(`what.${item}Text`)}</p>
                {item === "formulas" && (
                  <Link
                    href="/formulas"
                    className="inline-flex min-h-11 items-center self-start text-sm text-link underline underline-offset-3"
                  >
                    {t("what.formulasLink")}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Part>

        <Part id="data" title={t("data.title")}>
          <ul className={THREE}>
            {(["private", "erase", "open"] as const).map((item) => (
              <li key={item} className={ITEM}>
                <h3 className="text-[1.0625rem] font-semibold">{t(`data.${item}`)}</h3>
                <p className="text-sm text-muted-foreground">{t(`data.${item}Text`)}</p>
              </li>
            ))}
          </ul>
        </Part>

        <Part id="faq" title={t("faq.title")}>
          <div className="border-b border-border">
            {FAQ.map((item) => (
              <details key={item} className="group border-t border-border">
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 py-2.5 font-medium hover:bg-muted [&::-webkit-details-marker]:hidden">
                  <ChevronDown
                    aria-hidden="true"
                    className="size-4 -rotate-90 text-muted-foreground transition-transform group-open:rotate-0 motion-reduce:transition-none"
                  />
                  {t(`faq.${item}`)}
                </summary>
                <p className="max-w-prose pb-4 pl-6.5 text-sm text-muted-foreground">
                  {t(item === "free" ? freeAnswer(signup.mode) : `faq.${item}Answer`)}
                </p>
              </details>
            ))}
          </div>
        </Part>

        <section className="flex flex-col items-start gap-4 border-t border-border pt-8">
          <h2 className="text-[1.75rem] leading-[1.05] font-bold tracking-[-0.035em] lg:text-[2.5rem]">
            {t("end.title")}
          </h2>
          {demo && <p className="max-w-prose text-muted-foreground">{t("end.text")}</p>}
          {actions(true)}
          {steam}
        </section>

        <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>{t("footer")}</span>
          <span lang="en" className="italic">
            Never die untraded.
          </span>
          <a
            href={GITHUB}
            rel="noopener noreferrer"
            target="_blank"
            className="inline-flex min-h-11 items-center underline underline-offset-3"
          >
            GitHub
          </a>
        </footer>
      </div>
    </div>
  );
}
