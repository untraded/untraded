// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { type ReactNode, Suspense } from "react";
import { choosePlay, giveConsent } from "@/app/actions";
import { CodesForm } from "@/components/codes-form";
import { codesLabels } from "@/components/codes-labels";
import { ConsentText, knowsConsentText } from "@/components/consent-text";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";
import { FaceitStep } from "@/components/start/faceit-step";
import { StartLater } from "@/components/start/start-later";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { findExtension, findUploads, getMe, type Me } from "@/lib/api";
import { cn } from "@/lib/cn";
import { agreedToAnother } from "@/lib/consent";
import { faceitWay, SHOP_NAMES, safeInstall, shopsOf } from "@/lib/extension";
import { onboardingStep, readPlay } from "@/lib/onboarding";
import { operator } from "@/lib/site";
import { findArrivals } from "@/lib/start";
import { teamHref, teamsOf } from "@/lib/teams";

const LINK = "text-link underline underline-offset-3 hover:decoration-2";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("welcome"))("title") };
}

/**
 * A new player's first steps: their consent to the current text, then where they play, then what
 * brings those matches in: the FACEIT extension, or the two Steam codes for Premier (`?play=`; with
 * both, the codes then the extension). Only the consent is required: every later step can be
 * skipped, and opened again from the home page. The home page sends a player here once. Each step
 * is a panel. No context bar: the three steps sit under the title, and the page is about no
 * session or match.
 *
 * Who has nothing to do here is sent away before anything is sent: a `loading.tsx` would answer
 * first, and leave the redirect to a script.
 */
export default async function Welcome({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string; play?: string }>;
}) {
  const me = await getMe();
  if (!me) redirect("/");
  const { error, next: asked, play: chosen } = await searchParams;
  // Where the consent leads back to: a team invitation link, and nothing else.
  const next = asked && /^\/join\/[A-Za-z0-9_%.~-]{1,300}$/.test(asked) ? asked : null;
  const play = readPlay(chosen);
  const consenting = onboardingStep(me) === "consent";
  if (!consenting) {
    if (me.demo || next) redirect(next ?? "/");
    // Nothing to ask a player whose matches already come in: they gave their consent again, or
    // came back to this address.
    if (play === null && (me.source || (await findArrivals()))) redirect("/");
    // The codes are given: the settings ask for them again when they fail. Nor when the collection
    // is paused, maybe by an admin: giving them again would lift the pause.
    if (me.source && play === "premier") redirect("/");
    if (me.source && play === "both") redirect("/welcome?play=faceit");
  }
  const t = await getTranslations("welcome");
  const steps = [
    { key: "consent", label: t("stepConsent") },
    { key: "play", label: t("stepPlay") },
    { key: "matches", label: t("stepMatches") },
  ];
  const current = consenting ? 0 : play === null ? 1 : 2;
  return (
    <section className="flex max-w-3xl flex-col gap-5">
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold sm:text-[1.75rem]">{t("title")}</h1>
        <ol aria-label={t("steps")} className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {steps.map((s, i) => (
            <li
              key={s.key}
              aria-current={i === current ? "step" : undefined}
              className={cn(
                "flex items-center gap-2 text-muted-foreground",
                i === current && "font-semibold text-foreground",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-6 place-items-center rounded-full border border-border text-xs",
                  i === current && "border-foreground",
                  i < current && "bg-muted",
                )}
              >
                {i + 1}
              </span>
              {s.label}
            </li>
          ))}
        </ol>
      </div>
      {consenting ? (
        <ConsentStep
          me={me}
          error={error}
          next={next ?? (play ? `/welcome?play=${play}` : "/welcome")}
        />
      ) : (
        <Suspense fallback={<StepWaiting />}>
          {play === null ? (
            <PlayStep me={me} />
          ) : play === "faceit" ? (
            <FaceitPlay me={me} />
          ) : (
            <PremierPlay me={me} both={play === "both"} />
          )}
        </Suspense>
      )}
    </section>
  );
}

/** A step while what it depends on is read, whichever it is. */
function StepWaiting() {
  return (
    <Loading>
      <PanelSkeleton aside={null}>
        {slots(4).map((i) => (
          <SkeletonLine key={i} width="w-full max-w-prose" />
        ))}
      </PanelSkeleton>
    </Loading>
  );
}

/** "Where do you play?": each answer leads to its own step, and none is required. */
async function PlayStep({ me }: { me: Me }) {
  const [t, extension, uploads] = await Promise.all([
    getTranslations("start"),
    findExtension(),
    findUploads(),
  ]);
  // Asked of a player who has nothing yet: a link the extension never used changes nothing.
  const fresh = extension && { ...extension, linked_at: null };
  const way = faceitWay(fresh, uploads?.refusal === "off");
  const [shop] = extension ? shopsOf(safeInstall(extension.install)) : [];
  const browser = shop ? SHOP_NAMES[shop] : "";
  const choices = [
    {
      play: "faceit",
      name: "FACEIT",
      text:
        way === "either"
          ? t("chooseFaceitEither", { browser })
          : way === "only"
            ? t("chooseFaceitOnly", { browser })
            : t(
                way === "none"
                  ? "chooseFaceitNone"
                  : way === "file"
                    ? "chooseFaceitFile"
                    : way === "ask"
                      ? "wayAsk"
                      : "chooseFaceit",
              ),
    },
    {
      play: "premier",
      name: "Premier",
      text: t(me.can_add_source ? "choosePremier" : "choosePremierOperator"),
    },
    { play: "both", name: t("both"), text: t("chooseBoth") },
  ];
  return (
    <Panel title={t("where")} bodyClassName="flex flex-col gap-4 sm:py-4">
      <p className="max-w-prose text-[0.9375rem]">{t("whereLead")}</p>
      <form action={choosePlay} className="grid gap-2.5 sm:grid-cols-3">
        {choices.map((choice) => (
          <button
            key={choice.play}
            type="submit"
            name="play"
            value={choice.play}
            className="flex cursor-pointer flex-col gap-1 border border-border bg-background p-3.5 text-left outline-none hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex items-center justify-between gap-2 font-semibold">
              {choice.name}
              <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
            </span>
            <span className="text-[0.8125rem] text-muted-foreground">{choice.text}</span>
          </button>
        ))}
      </form>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
        <StartLater>{t("later")}</StartLater>
        <span>{t("laterHint")}</span>
      </div>
    </Panel>
  );
}

/** The FACEIT step, then the way to Premier's and out. */
async function FaceitPlay({ me }: { me: Me }) {
  const [t, extension, uploads] = await Promise.all([
    getTranslations("start"),
    findExtension(),
    findUploads(),
  ]);
  return (
    <>
      <FaceitStep extension={extension} uploads={uploads} />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <StartLater>{t("home")}</StartLater>
        {me.source === null && me.can_add_source && (
          <Link href="/welcome?play=premier" className={LINK}>
            {t("alsoPremier")}
          </Link>
        )}
      </div>
    </>
  );
}

/** The two Steam codes, for Premier; `both`: the FACEIT step comes next. */
async function PremierPlay({ me, both }: { me: Me; both: boolean }) {
  const [t, start] = await Promise.all([getTranslations("welcome"), getTranslations("start")]);
  // Someone who came in by a team's link: the team needs only the consent.
  const team = teamsOf(me)[0];
  const faceit = "/welcome?play=faceit";
  return (
    <>
      <Panel title={t("stepCodes")} bodyClassName="flex flex-col gap-4 sm:py-4">
        {me.can_add_source ? (
          <>
            <p className="max-w-prose text-[0.9375rem]">{t("codesLead")}</p>
            {team && (
              <p className="max-w-prose text-muted-foreground">
                {t("codesOptional")}{" "}
                <Link href={teamHref(team.slug)} className={LINK}>
                  {t("codesLater")}
                </Link>
              </p>
            )}
            <CodesForm labels={await codesLabels()} next={both ? faceit : "/"} />
          </>
        ) : (
          <p className="max-w-prose">{t("operator")}</p>
        )}
      </Panel>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        {both ? (
          <Link href={faceit} className={me.can_add_source ? LINK : buttonVariants()}>
            {start(me.can_add_source ? "skipToFaceit" : "nextFaceit")}
          </Link>
        ) : (
          <>
            <StartLater>{start(me.can_add_source ? "later" : "home")}</StartLater>
            <Link href={faceit} className={LINK}>
              {start("alsoFaceit")}
            </Link>
          </>
        )}
      </div>
    </>
  );
}

async function ConsentStep({
  me,
  error,
  next,
}: {
  me: Me;
  error: string | undefined;
  /** Where to go once consented: a team invitation link, or the next step here. */
  next: string;
}) {
  const t = await getTranslations("welcome");
  const text = await getTranslations("consent");
  const version = me.consent_version;
  const notice = !me.consent
    ? t("consentLead")
    : !me.consent.analysis
      ? t("withdrawn")
      : t("outdated");
  if (!(await knowsConsentText(version))) {
    return (
      <p role="alert" className="max-w-prose text-destructive">
        {t("unknownText", { version, email: operator().email ?? t("emailUnset") })}
      </p>
    );
  }
  const bold = { b: (chunks: ReactNode) => <strong className="font-semibold">{chunks}</strong> };
  // What changed since the text they had agreed to, in a few lines. Box 2 is never ticked for
  // them: they agreed to it for another text.
  const hadCorpus = me.consent?.research_corpus === true;
  const news =
    agreedToAnother(me) && text.has(`v${version}.news`)
      ? Object.keys(text.raw(`v${version}.news`) as Record<string, string>)
      : [];
  const box = (name: string, required: boolean, path: string, hintId?: string) => (
    <label className="flex max-w-[70ch] cursor-pointer gap-3 border border-border bg-background p-3 text-[0.9375rem] has-checked:border-foreground">
      <input
        type="checkbox"
        name={name}
        required={required}
        aria-describedby={hintId}
        className="mt-1 size-4 shrink-0 accent-primary"
      />
      <span>{text.rich(`v${version}.${path}`, bold)}</span>
    </label>
  );
  return (
    <div className="flex flex-col gap-3.5">
      <p className="max-w-prose text-muted-foreground">{notice}</p>
      {news.length > 0 && (
        <Panel title={t("changes")} bodyClassName="flex flex-col gap-3 sm:py-4">
          <ul className="flex max-w-[70ch] list-disc flex-col gap-1.5 pl-5 text-[0.9375rem] marker:text-muted-foreground">
            {news.map((item) => (
              <li key={item}>{text.rich(`v${version}.news.${item}`, bold)}</li>
            ))}
          </ul>
          <p className="max-w-[70ch] text-sm text-muted-foreground">
            {t.rich("changesRefuse", {
              link: (chunks) => (
                <Link href="/settings#consent" className={LINK}>
                  {chunks}
                </Link>
              ),
            })}
          </p>
        </Panel>
      )}
      {/* The text in two panels, in its own order: its title in the first band, its last section
          ("8. Your consent", the two boxes) in the second. */}
      <Panel title={text(`v${version}.title`)} bodyClassName="sm:py-4">
        <ConsentText version={version} titled={false} />
        <p className="mt-4 text-[0.8125rem] text-muted-foreground">{text(`v${version}.version`)}</p>
      </Panel>
      <Panel title={text(`v${version}.agree`)} bodyClassName="sm:py-4">
        <form action={giveConsent} className="flex flex-col gap-3">
          <input type="hidden" name="text_version" value={version} />
          <input type="hidden" name="next" value={next} />
          {box("analysis", true, "box1")}
          {box("research_corpus", false, "box2", hadCorpus ? "box2-again" : undefined)}
          {hadCorpus && (
            <p id="box2-again" className="max-w-[70ch] text-sm text-muted-foreground">
              {t("box2Again")}
            </p>
          )}
          {error && (
            <p role="alert" className="max-w-prose text-destructive">
              {t(error === "version" ? "errorVersion" : "errorFailed")}
            </p>
          )}
          <Button type="submit" className="w-fit">
            {t("agreeButton")}
          </Button>
        </form>
      </Panel>
    </div>
  );
}
