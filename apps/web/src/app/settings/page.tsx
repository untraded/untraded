// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import {
  eraseMe,
  giveConsent,
  setHabitSettings,
  setLocale,
  setReferencesSetting,
  setTheme,
  setTone,
  withdrawConsent,
} from "@/app/actions";
import { setShareSolo } from "@/app/teams/actions";
import { Choice } from "@/components/choice";
import { CodesForm } from "@/components/codes-form";
import { codesLabels } from "@/components/codes-labels";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { ConsentText, knowsConsentText } from "@/components/consent-text";
import { ExtensionPanel } from "@/components/extension/extension-panel";
import { NotificationsPanel } from "@/components/notifications/notifications-panel";
import { InstallSetting } from "@/components/pwa/install-setting";
import { SignOutForm } from "@/components/sign-out";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import {
  LOCALES,
  pickTheme,
  pickTone,
  THEME_COOKIE,
  THEMES,
  TONE_COOKIE,
  TONES,
} from "@/i18n/locale";
import {
  findExtension,
  findHabits,
  findNotifications,
  findReferencesSetting,
  findTeam,
  findTeamAgreement,
  findUploads,
  getMe,
  type HabitsReport,
  type Me,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { dateTime } from "@/lib/format";
import {
  bandEnds,
  faceitOff,
  HABIT_BAND,
  HABIT_BAND_CHOICES,
  HABIT_ELO_BAND,
  HABIT_ELO_BAND_CHOICES,
  HABIT_MODES,
  storedHabitSettings,
} from "@/lib/habits";
import { onboardingStep } from "@/lib/onboarding";
import { awaitsAgreement, teamEntry } from "@/lib/team-agreement";
import { teamsOf } from "@/lib/teams";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings"))("title") };
}

/**
 * The player's settings, one panel per subject: the preferences this browser keeps, then (not in
 * the read-only demo) how their reports come to them, their consent and how their matches are followed, the FACEIT extension,
 * their Steam account, and last the erasure, which the consent panel points down to. No context bar: the page is about no
 * session or match, and has no figures to keep in view.
 */
export default async function Settings({
  searchParams,
}: {
  searchParams: Promise<{
    erase?: string;
    share?: string;
    withdraw?: string;
    habits?: string;
    references?: string;
    discord?: string;
    notifications?: string;
  }>;
}) {
  const [
    me,
    t,
    advice,
    store,
    locale,
    params,
    extension,
    uploads,
    habits,
    references,
    notifications,
  ] = await Promise.all([
    getMe(),
    getTranslations("settings"),
    getTranslations("advice"),
    cookies(),
    getLocale(),
    searchParams,
    findExtension(),
    findUploads(),
    findHabits(),
    findReferencesSetting(),
    findNotifications(),
  ]);
  if (!me) redirect("/");
  const [demo, install] = await Promise.all([getTranslations("demo"), getTranslations("install")]);
  return (
    <section className="flex max-w-3xl flex-col gap-3.5">
      <h1 className="mb-2 text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
      {/* "Saved in this browser" is said of the preferences alone: it sits in their band. */}
      <Panel title={t("preferences")} aside={t("lead")} flush>
        <Row title={t("tone")} hint={t("toneHint")}>
          <Choice
            action={setTone}
            name="tone"
            label={t("tone")}
            value={pickTone(store.get(TONE_COOKIE)?.value)}
            options={TONES.map((tone) => ({ value: tone, label: advice(tone) }))}
          />
        </Row>
        <Row title={t("language")} hint={t("languageHint")}>
          <Choice
            action={setLocale}
            name="locale"
            label={t("language")}
            value={locale}
            options={LOCALES.map((code) => ({ value: code, label: t(`languages.${code}`) }))}
          />
        </Row>
        <Row title={t("theme")} hint={t("themeHint")}>
          <Choice
            action={setTheme}
            name="theme"
            label={t("theme")}
            value={pickTheme(store.get(THEME_COOKIE)?.value)}
            options={THEMES.map((theme) => ({ value: theme, label: t(`themes.${theme}`) }))}
          />
        </Row>
        <InstallSetting
          labels={{
            title: install("settingTitle"),
            hint: install("settingHint"),
            install: install("install"),
          }}
        />
      </Panel>
      {me.demo ? (
        <p className="rounded-md border border-dashed border-border bg-card px-3.5 py-2.5 text-sm text-muted-foreground">
          {demo("settings")}
        </p>
      ) : (
        <>
          {notifications && (
            <NotificationsPanel
              notifications={notifications}
              outcome={params.discord}
              failed={params.notifications === "failed"}
            />
          )}
          <ConsentPanel
            me={me}
            refused={params.withdraw}
            references={references}
            referencesFailed={params.references === "failed"}
          />
          <FollowPanel me={me} />
          {habits && <HabitsPanel habits={habits} outcome={params.habits} />}
          {teamsOf(me).length > 0 && <TeamsPanel me={me} failed={params.share === "failed"} />}
        </>
      )}
      <ExtensionPanel extension={extension} demo={me.demo === true} uploads={uploads} />
      <Panel title={t("account")}>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <p className="min-w-0 text-sm break-words text-muted-foreground">
            {t("signedInAs", { name: me.display_name })}
          </p>
          <SignOutForm label={t("signOut")} />
        </div>
      </Panel>
      {!me.demo && <ErasePanel refusal={params.erase} />}
    </section>
  );
}

/** One setting in a panel's list: its name and what it does, its control at the right. */
function Row({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3 first:border-t-0">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-[0.8125rem] text-muted-foreground">{hint}</p>
      </div>
      {children}
    </div>
  );
}

/**
 * What the habits compare the player with: their level or the one above, the mode (the one with
 * the most comparable matches, or Premier or FACEIT), and a band chosen by hand in each mode for a
 * player without a recent Premier rating or a known FACEIT ELO. Kept on their account (`PUT
 * /me/settings/habits`), so the habits page and the report's reminder follow it. Each form sends
 * the whole setting, the rest as it stands.
 */
async function HabitsPanel({ habits, outcome }: { habits: HabitsReport; outcome?: string }) {
  const t = await getTranslations("settings");
  const h = await getTranslations("habits");
  const locale = (await getLocale()) as "en" | "fr";
  const settings = storedHabitSettings(habits);
  // Without a FACEIT key the instance compares in Premier only: no mode to choose, no ELO band.
  const faceit = !faceitOff(habits);
  const segment =
    "h-7 rounded-sm px-2.5 text-[0.8125rem] text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground";
  const row =
    "flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3";
  /** The parts of the setting a form does not change, as they stand. */
  const kept = (...names: (keyof typeof settings)[]) =>
    names.map((name) => (
      <input key={name} type="hidden" name={name} value={settings[name] ?? ""} />
    ));
  const bandRow = (
    kind: "band" | "faceit_band",
    choices: readonly number[],
    width: number,
    keys: { label: string; hint: string; auto: string; option: string },
  ) => {
    const chosen = settings[kind];
    const id = kind === "band" ? "habits-band" : "habits-elo-band";
    return (
      <form action={setHabitSettings} className={row}>
        {kept("reference", "mode", kind === "band" ? "faceit_band" : "band")}
        <div className="min-w-0">
          <label htmlFor={id} className="text-sm font-semibold">
            {t(keys.label)}
          </label>
          <p id={`${id}-hint`} className="max-w-prose text-[0.8125rem] text-muted-foreground">
            {t(keys.hint)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <select
            // Remounted on the saved value: React resets an uncontrolled form after its action,
            // and a select keeps its first default otherwise.
            key={chosen ?? "auto"}
            id={id}
            name={kind}
            defaultValue={chosen ?? ""}
            aria-describedby={`${id}-hint`}
            className="h-9 rounded-md border border-border bg-card px-2.5 text-sm tabular-nums"
          >
            <option value="">{t(keys.auto)}</option>
            {choices.map((low) => (
              <option key={low} value={low}>
                {t(keys.option, bandEnds(low, low + width, locale))}
              </option>
            ))}
          </select>
          <Button type="submit" variant="outline">
            {t("habitsSave")}
          </Button>
        </div>
      </form>
    );
  };
  const errors: Record<string, string> = {
    band_invalid: "habitsBandInvalid",
    faceit_band_invalid: "habitsEloBandInvalid",
    failed: "habitsFailed",
  };
  const error = outcome ? errors[outcome] : undefined;
  return (
    <Panel title={<span id="habits">{t("habitsTitle")}</span>} flush>
      <form
        action={setHabitSettings}
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 px-3.5 py-3"
      >
        {kept("mode", "band", "faceit_band")}
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{t("habitsReference")}</h3>
          <p className="text-[0.8125rem] text-muted-foreground">{t("habitsReferenceHint")}</p>
        </div>
        <fieldset className="m-0 inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
          <legend className="sr-only">{t("habitsReference")}</legend>
          {(["level", "above"] as const).map((value) => (
            <button
              key={value}
              type="submit"
              name="reference"
              value={value}
              aria-pressed={settings.reference === value}
              className={segment}
            >
              {h(`references.${value}`)}
            </button>
          ))}
        </fieldset>
      </form>
      {/* Kept while a mode is forced, so that it can be set back to auto. */}
      {(faceit || settings.mode !== "auto") && (
        <form action={setHabitSettings} className={row}>
          {kept("reference", "band", "faceit_band")}
          <div className="min-w-0">
            <h3 className="text-sm font-semibold">{t("habitsMode")}</h3>
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
              {t("habitsModeHint")}
            </p>
          </div>
          <fieldset className="m-0 inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
            <legend className="sr-only">{t("habitsMode")}</legend>
            {(["auto", ...HABIT_MODES] as const).map((value) => (
              <button
                key={value}
                type="submit"
                name="mode"
                value={value}
                aria-pressed={settings.mode === value}
                className={segment}
              >
                {t(`habitsModes.${value}`)}
              </button>
            ))}
          </fieldset>
        </form>
      )}
      {bandRow("band", HABIT_BAND_CHOICES, HABIT_BAND, {
        label: "habitsBand",
        hint: "habitsBandHint",
        auto: "habitsBandAuto",
        option: "habitsBandOption",
      })}
      {faceit &&
        bandRow("faceit_band", HABIT_ELO_BAND_CHOICES, HABIT_ELO_BAND, {
          label: "habitsEloBand",
          hint: "habitsEloBandHint",
          auto: "habitsEloBandAuto",
          option: "habitsEloBandOption",
        })}
      {/* Always there, so that "saved" is announced when it fills; an error is an alert. */}
      <p role="status" className="px-3.5 pb-2.5 text-sm text-muted-foreground empty:pb-0">
        {outcome === "saved" ? t("habitsSaved") : ""}
      </p>
      {error && (
        <p
          role="alert"
          className="border-t border-line-soft px-3.5 py-2.5 text-sm text-destructive"
        >
          {t(error)}
        </p>
      )}
    </Panel>
  );
}

/**
 * The player's consent: read the text they agreed to, change box 2, count in the references by
 * level or not (whatever the consent: their matches stay), or withdraw it.
 */
async function ConsentPanel({
  me,
  refused,
  references,
  referencesFailed,
}: {
  me: Me;
  refused: string | undefined;
  references: { opt_out: boolean } | null;
  referencesFailed: boolean;
}) {
  const t = await getTranslations("settings");
  const locale = (await getLocale()) as "en" | "fr";
  const timeZone = await getTimeZone();
  const { consent } = me;
  const given = consent?.analysis ? consent : null;
  const current = given?.text_version === me.consent_version;
  // The text they agreed to stays readable, and their consent can be withdrawn, whether or not
  // they agree to the newer one.
  const readable = given !== null && (await knowsConsentText(given.text_version));
  const status = !consent
    ? t("consentNone")
    : !consent.analysis
      ? t("consentWithdrawn")
      : consent.text_version !== me.consent_version
        ? t("consentOutdated")
        : t("consentGiven", {
            date: dateTime(consent.recorded_at, locale, timeZone),
            version: consent.text_version,
          });
  const segment =
    "h-7 rounded-sm px-2.5 text-[0.8125rem] text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground";
  return (
    <Panel title={<span id="consent">{t("consentTitle")}</span>} flush>
      <div className="flex flex-col gap-3 px-3.5 py-3">
        <p className="text-sm text-muted-foreground">{status}</p>
        {!current && (
          <Link href="/welcome" className={cn(buttonVariants(), "w-fit")}>
            {t(given ? "readNew" : consent ? "giveAgain" : "readText")}
          </Link>
        )}
        {readable && (
          <details className="group rounded-md border border-border">
            <summary className="cursor-pointer rounded-md px-3 py-2 text-sm font-medium group-open:rounded-b-none hover:bg-muted">
              {current ? t("readText") : t("readAccepted", { version: given.text_version })}
            </summary>
            <div className="border-t border-line-soft p-4">
              <ConsentText version={given.text_version} level={3} />
            </div>
          </details>
        )}
      </div>
      {given && current && (
        <>
          <form
            action={giveConsent}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3"
          >
            <input type="hidden" name="text_version" value={given.text_version} />
            <input type="hidden" name="analysis" value="on" />
            <input type="hidden" name="next" value="/settings" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">{t("corpus")}</h3>
              <p className="text-[0.8125rem] text-muted-foreground">{t("corpusHint")}</p>
            </div>
            <fieldset className="m-0 inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
              <legend className="sr-only">{t("corpus")}</legend>
              {(["on", "off"] as const).map((value) => (
                <button
                  key={value}
                  type="submit"
                  name="research_corpus"
                  value={value}
                  aria-pressed={given.research_corpus === (value === "on")}
                  className={segment}
                >
                  {t(value === "on" ? "yes" : "no")}
                </button>
              ))}
            </fieldset>
          </form>
        </>
      )}
      {references && (
        <form
          id="references"
          action={setReferencesSetting}
          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3"
        >
          <div className="min-w-0">
            <h3 className="text-sm font-semibold">{t("references")}</h3>
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
              {t("referencesHint")}
            </p>
            {referencesFailed && (
              <p role="alert" className="mt-1 text-sm text-destructive">
                {t("referencesFailed")}
              </p>
            )}
          </div>
          <fieldset className="m-0 inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
            <legend className="sr-only">{t("references")}</legend>
            {(["on", "off"] as const).map((value) => (
              <button
                key={value}
                type="submit"
                name="count"
                value={value}
                aria-pressed={references.opt_out === (value === "off")}
                className={segment}
              >
                {t(value === "on" ? "yes" : "no")}
              </button>
            ))}
          </fieldset>
        </form>
      )}
      {given && (
        <>
          <form
            action={withdrawConsent}
            className="flex flex-col items-start gap-2.5 border-t border-line-soft px-3.5 py-3"
          >
            <input type="hidden" name="text_version" value={given.text_version} />
            <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
              {t("withdrawHint")}
              {teamsOf(me).length > 0 && <> {t("withdrawTeams")}</>}
            </p>
            {(refused === "owner" || refused === "failed") && (
              <p role="alert" className="max-w-prose text-sm text-destructive">
                {t(refused === "owner" ? "withdrawOwner" : "withdrawFailed")}
              </p>
            )}
            <ConfirmSubmit
              label={t("withdraw")}
              question={t("withdrawConfirm")}
              confirm={t("confirm")}
              cancel={t("cancel")}
            />
          </form>
        </>
      )}
    </Panel>
  );
}

/** How the collector follows the player's matches, and their codes again when it fails. */
async function FollowPanel({ me }: { me: Me }) {
  const t = await getTranslations("settings");
  const locale = (await getLocale()) as "en" | "fr";
  const timeZone = await getTimeZone();
  const { source } = me;
  const status = !source
    ? t("followNone")
    : !source.enabled
      ? t("followPaused")
      : source.last_success_at
        ? t("followOn", { date: dateTime(source.last_success_at, locale, timeZone) })
        : t("followOnNever");
  const error = source?.last_error;
  return (
    <Panel title={t("followTitle")} flush>
      <p className="px-3.5 py-3 text-sm text-muted-foreground">{status}</p>
      {onboardingStep(me) === "codes" && (
        <div className="border-t border-line-soft px-3.5 py-3">
          <Link
            href="/welcome?play=premier"
            className={cn(buttonVariants({ variant: "outline" }), "w-fit")}
          >
            {t("giveCodes")}
          </Link>
        </div>
      )}
      {error && (
        <div className="flex flex-col gap-4 border-t border-line-soft px-3.5 py-3">
          <p
            role="status"
            className="max-w-prose rounded-md border border-border border-l-[3px] border-l-destructive px-3 py-2 text-sm"
          >
            {error === "403"
              ? t("error403")
              : error === "412"
                ? t("error412")
                : error === "unreadable"
                  ? t("errorUnreadable")
                  : t("errorOther", { error })}
          </p>
          <h3 className="text-sm font-semibold">{t("codesAgain")}</h3>
          <CodesForm labels={await codesLabels()} next="/settings" />
        </div>
      )}
    </Panel>
  );
}

/**
 * Whether each of the player's teams sees their solo matches, team by team (off by default). The
 * value is read from each team; a team the API cannot give is left out. One that waits for their
 * agreement links to it instead, with the way to stop sharing, which takes none.
 */
async function TeamsPanel({ me, failed }: { me: Me; failed: boolean }) {
  const t = await getTranslations("teams");
  const s = await getTranslations("settings");
  const agreement = await getTranslations("teamAgreement");
  const waiting = await Promise.all(
    teamsOf(me)
      .filter(awaitsAgreement)
      .map(async (w) => ({ ...w, shared: (await findTeamAgreement(w.slug))?.share_solo === true })),
  );
  const teams = await Promise.all(
    teamsOf(me)
      .filter((w) => !awaitsAgreement(w))
      .map((w) => findTeam(w.slug)),
  );
  const segment =
    "h-7 rounded-sm px-2.5 text-[0.8125rem] text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground";
  return (
    <section id="teams" aria-label={t("share.title")}>
      <Panel title={t("share.title")} flush>
        <p className="px-3.5 py-3 text-[0.8125rem] text-muted-foreground">{t("share.lead")}</p>
        {failed && (
          <p role="alert" className="px-3.5 pb-3 text-sm text-destructive">
            {t("share.failed")}
          </p>
        )}
        {waiting.map((w) => (
          <div
            key={w.id}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3"
          >
            <div className="min-w-0">
              <h3 className="text-sm font-semibold break-words">
                {agreement("waiting", { team: w.name })}
              </h3>
              <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
                {agreement("waitingHint")}
                {w.shared && <> {t("share.waitingHint")}</>}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {w.shared && (
                <form action={setShareSolo}>
                  <input type="hidden" name="slug" value={w.slug} />
                  <Button
                    type="submit"
                    name="share"
                    value="off"
                    variant="outline"
                    aria-label={t("share.stopFor", { team: w.name })}
                  >
                    {t("share.stop")}
                  </Button>
                </form>
              )}
              <Link
                href={teamEntry(w)}
                className={cn(buttonVariants({ variant: "outline" }), "w-fit")}
              >
                {agreement("read")}
              </Link>
            </div>
          </div>
        ))}
        {teams.map((team) => {
          const shared = team?.members.find((m) => m.steam_id === me.steam_id)?.share_solo;
          if (!team || shared === null || shared === undefined) return null;
          const label = t("share.labelFor", { team: team.name });
          return (
            <form
              key={team.id}
              action={setShareSolo}
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3"
            >
              <input type="hidden" name="slug" value={team.slug} />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold break-words">{label}</h3>
                <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
                  {t("share.hint", { team: team.name })}
                </p>
              </div>
              <fieldset className="m-0 inline-flex shrink-0 rounded-md border border-border bg-card p-0.5">
                <legend className="sr-only">{label}</legend>
                {(["on", "off"] as const).map((value) => (
                  <button
                    key={value}
                    type="submit"
                    name="share"
                    value={value}
                    aria-pressed={shared === (value === "on")}
                    className={segment}
                  >
                    {s(value === "on" ? "yes" : "no")}
                  </button>
                ))}
              </fieldset>
            </form>
          );
        })}
      </Panel>
    </section>
  );
}

/** The player's right to erasure: what goes, what stays, and that it is final. */
async function ErasePanel({ refusal }: { refusal: string | undefined }) {
  const t = await getTranslations("settings");
  const items = Object.keys(t.raw("eraseItems") as Record<string, string>);
  return (
    // A named region, as before: a screen reader can jump to it (`Panel` names none).
    <section id="erase" aria-label={t("eraseTitle")} className="mt-4">
      <Panel
        title={t("eraseTitle")}
        className="border-destructive/40"
        bodyClassName="flex flex-col gap-3"
      >
        <div className="flex max-w-prose flex-col gap-2 text-sm">
          <p>{t("eraseLead")}</p>
          <ul className="flex list-disc flex-col gap-1 pl-5 marker:text-muted-foreground">
            {items.map((item) => (
              <li key={item}>{t(`eraseItems.${item}`)}</li>
            ))}
          </ul>
          <p className="text-muted-foreground">{t("eraseShared")}</p>
          <p className="font-semibold">{t("eraseFinal")}</p>
        </div>
        {(refusal === "failed" || refusal === "owner") && (
          <p role="alert" className="text-sm text-destructive">
            {t(refusal === "owner" ? "eraseOwner" : "eraseFailed")}
          </p>
        )}
        <form action={eraseMe} className="flex flex-col items-start gap-2">
          <ConfirmSubmit
            label={t("erase")}
            question={t("eraseConfirm")}
            confirm={t("eraseYes")}
            cancel={t("cancel")}
          />
        </form>
      </Panel>
    </section>
  );
}
