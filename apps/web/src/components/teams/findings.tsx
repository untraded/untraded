// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Climate } from "@/components/climate";
import { Hero, HeroTitle } from "@/components/hero";
import { ReliefBare } from "@/components/relief-proof";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale, Theme } from "@/i18n/locale";
import type { TeamFinding, TeamFindings, TeamSituation } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, number, percent, signed } from "@/lib/format";
import { headlineSize } from "@/lib/headline";
import { HIT } from "@/lib/hit";
import { isDrawn } from "@/lib/proof-view";
import { HOME_LINES, shares, situationFilters, stateOf } from "@/lib/team-findings";
import { countedIn } from "@/lib/team-rounds";
import { statsHref } from "@/lib/team-stats";
import { teamHref } from "@/lib/teams";

const METHOD = "https://github.com/untraded/untraded/blob/main/docs/team-findings.md";
const QUIET = cn(
  "underline decoration-muted-foreground underline-offset-3 hover:text-foreground hover:decoration-foreground",
  HIT,
);

/** The `id` of the page's first thing to work on. */
const FIRST_ID = "first-finding";

type T = Awaited<ReturnType<typeof getTranslations<"teamFindings">>>;

/** A situation in words: "T side on Dust2", "Pistol rounds". */
function nameOf(t: T, of: TeamSituation): string {
  return t(`situation.${of.kind}`, {
    map: of.map ? mapName(of.map) : "",
    side: of.side ?? "",
    site: of.site ?? "",
  });
}

/** What a finding is compared with, a key of `teamFindings.against`. */
function againstOf({ against, kind }: TeamFinding) {
  return against === "even" || kind === "pistol" || kind === "full_buys" ? "even" : kind;
}

/**
 * One finding: the situation, the share of its rounds won beside what it is compared with, and the
 * way to those very rounds. `detailed`, under a title of its own, adds the interval of the gap
 * and how many matches it is over.
 */
async function FindingRow({
  finding,
  href,
  detailed = false,
}: {
  finding: TeamFinding;
  href: string | null;
  detailed?: boolean;
}) {
  const [t, locale] = await Promise.all([
    getTranslations("teamFindings"),
    getLocale() as Promise<Locale>,
  ]);
  const { here, reference } = shares(finding);
  const name = nameOf(t, finding);
  const Heading = detailed ? "h4" : "h3";
  // A bound close to the comparison keeps its decimal: "0 points" would read as no gap at all.
  const digits = finding.gap.some((bound) => Math.abs(bound) < 0.1) ? 1 : 0;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-line-soft py-3 first:border-t-0">
      <div className="min-w-0 flex-1 basis-56">
        <Heading className="text-[0.9375rem] leading-snug font-semibold">{name}</Heading>
        <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">
          {t.rich("share", {
            rate: number(here, locale),
            b: (chunks) => <b className="font-semibold text-foreground">{chunks}</b>,
          })}
          {", "}
          {t(`against.${againstOf(finding)}`, {
            rate: number(reference, locale),
            side: finding.side ?? "",
          })}
        </p>
        {detailed && (
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            {t("gap", {
              low: signed(finding.gap[0] * 100, locale, digits),
              high: signed(finding.gap[1] * 100, locale, digits),
            })}
            {" · "}
            {t("matches", { count: finding.matches })}
          </p>
        )}
      </div>
      {href && (
        <Link
          href={href}
          prefetch={false}
          className={cn(buttonVariants({ variant: "outline" }), "max-sm:w-full")}
        >
          {t("see", { count: finding.rounds })}
          <span className="sr-only">{`, ${name}`}</span>
        </Link>
      )}
    </li>
  );
}

/** Why nothing is shown, and what is missing: never a finding for want of data. */
async function Nothing({
  findings,
  waiting = false,
}: {
  findings: TeamFindings;
  /** Also says how many matches wait for their numbers, unless the page already does. */
  waiting?: boolean;
}) {
  const [t, stats] = await Promise.all([
    getTranslations("teamFindings"),
    getTranslations("teamStats"),
  ]);
  const { closest, min_rounds, min_matches, pending } = findings;
  const state = stateOf(findings);
  const own = closest && closest.rounds >= min_rounds && closest.matches >= min_matches;
  return (
    <div className="flex max-w-prose flex-col gap-1.5 text-muted-foreground">
      <p className="text-foreground">
        {state === "none"
          ? t("none")
          : state === "few"
            ? t("few")
            : state === "pending"
              ? stats("pending", { count: pending })
              : t("empty", { days: findings.days })}
      </p>
      {state !== "none" && <p>{t("needs", { rounds: min_rounds, matches: min_matches })}</p>}
      {state === "few" && closest && (
        <p className="tabular-nums">
          {own
            ? t("closestOthers", {
                situation: nameOf(t, closest),
                others: closest.others_rounds ?? 0,
                min: min_rounds,
              })
            : t("closest", {
                situation: nameOf(t, closest),
                rounds: closest.rounds,
                matches: closest.matches,
              })}
        </p>
      )}
      {waiting && (state === "few" || state === "none") && pending > 0 && (
        <p>{stats("pending", { count: pending })}</p>
      )}
    </div>
  );
}

/** How the findings are chosen, folded, with how many situations were compared. */
async function Method({ findings, className }: { findings: TeamFindings; className?: string }) {
  const [t, locale] = await Promise.all([
    getTranslations("teamFindings"),
    getLocale() as Promise<Locale>,
  ]);
  return (
    <details className={cn("text-[0.8125rem] text-muted-foreground", className)}>
      <summary className="w-fit cursor-pointer py-1 underline decoration-dotted underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {t("method")}
      </summary>
      <div className="mt-1 flex max-w-prose flex-col gap-1.5 pb-1">
        <p>{t("methodAgainst")}</p>
        <p>{t("methodChance", { margin: number(findings.margin * 100, locale) })}</p>
        <p>
          {t("methodOrder")} {t("compared", { count: findings.compared })}
          {". "}
          <a
            href={METHOD}
            rel="noopener noreferrer"
            className="text-link underline underline-offset-3"
          >
            {t("methodLink")}
          </a>
        </p>
      </div>
    </details>
  );
}

/**
 * The first screen of a team's home, as the player's: the first thing to work on in large type, the
 * share of its rounds won over what it is compared with, its rounds as the page's main button, and
 * the model of its map. Then the rest of what to work on beside what works. Without anything beyond
 * chance, or enough rounds, the same place says so.
 */
export async function HomeFindings({
  slug,
  findings,
  sends,
  above,
  map,
  theme,
}: {
  slug: string;
  findings: TeamFindings;
  /** The member may send the team's matches: what a team without any needs first. */
  sends: boolean;
  /** Over the headline: the team's name. */
  above: ReactNode;
  /** The map to show where the finding is about none: the team's latest. */
  map: string | null;
  theme: Theme;
}) {
  const [t, stats, locale] = await Promise.all([
    getTranslations("teamFindings"),
    getTranslations("teamStats"),
    getLocale() as Promise<Locale>,
  ]);
  const rounds = countedIn(slug, findings);
  const { work, strengths } = findings;
  const more = Math.max(0, work.length - HOME_LINES) + Math.max(0, strengths.length - HOME_LINES);
  const over = t("over", { days: findings.days });
  const all = (
    <Link href={statsHref(slug, findings)} className={QUIET}>
      {more > 0 ? t("more", { count: more }) : t("allStats")}
    </Link>
  );
  const method = findings.compared > 0 && <Method findings={findings} />;
  const [first] = work;
  const shown = first?.map ?? map;
  const picture = isDrawn(shown) ? <ReliefBare map={shown} theme={theme} /> : null;
  if (!first) {
    const found = stateOf(findings) === "found";
    return (
      <>
        <Climate map={shown} />
        <Hero picture={picture} height="page" labelledBy={FIRST_ID}>
          {above}
          {/* Which period, unless the sentence under the title names it itself. */}
          {stateOf(findings) !== "empty" && (
            <p className="mb-1.5 text-sm text-muted-foreground">{over}</p>
          )}
          <HeroTitle id={FIRST_ID} size="medium">
            {t("work")}
          </HeroTitle>
          <div className="mt-4 flex flex-col gap-3">
            {found ? (
              <>
                <p className="max-w-prose">{t("noWork")}</p>
                {findings.pending > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {stats("pending", { count: findings.pending })}
                  </p>
                )}
              </>
            ) : (
              <Nothing findings={findings} waiting />
            )}
            {sends && stateOf(findings) === "empty" && (
              <Link href={teamHref(slug, "upload")} className={cn(buttonVariants(), "w-fit")}>
                {t("send")}
              </Link>
            )}
            {findings.matches > 0 && <p className="text-sm">{all}</p>}
            {method}
          </div>
        </Hero>
        {found && <Strengths findings={findings} rounds={rounds} over={over} />}
      </>
    );
  }
  const name = nameOf(t, first);
  const { here, reference } = shares(first);
  const href = rounds(situationFilters(first));
  const next = work.slice(1, HOME_LINES);
  return (
    <>
      <Climate map={shown} />
      <Hero picture={picture} height="page" labelledBy={FIRST_ID}>
        {above}
        <p className="mb-1.5 text-sm text-muted-foreground">
          {t("work")}, {over}
        </p>
        <HeroTitle id={FIRST_ID} size={headlineSize(name)}>
          {name}
        </HeroTitle>
        <p className="mt-5 flex items-center gap-4 text-lg leading-tight sm:gap-5 sm:text-xl">
          <span className="-ml-[0.03em] font-heading text-[clamp(3.5rem,7.5cqw,6rem)] leading-[0.85] font-extrabold tracking-[-0.05em] whitespace-nowrap text-highlight [font-feature-settings:normal]">
            {percent(here, locale)}
          </span>{" "}
          <span className="min-w-0">
            <span className="block font-medium">{t("wonShare")}</span>{" "}
            <span className="block text-[0.9375rem] text-muted-foreground sm:text-base">
              {t(`against.${againstOf(first)}`, {
                rate: number(reference, locale),
                side: first.side ?? "",
              })}
            </span>
          </span>
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2.5 pointer-coarse:gap-y-3">
          {href && (
            <Link
              href={href}
              prefetch={false}
              className={cn(buttonVariants({ variant: "default" }), "max-sm:w-full")}
            >
              {t("see", { count: first.rounds })}
              <span className="sr-only">{`, ${name}`}</span>
            </Link>
          )}
          <span className="text-sm">{all}</span>
        </div>
        <div className="mt-3">
          {findings.pending > 0 && (
            <p className="text-xs text-muted-foreground">
              {stats("pending", { count: findings.pending })}
            </p>
          )}
          {method}
        </div>
      </Hero>
      <div
        className={cn(
          "grid grid-cols-1 items-start gap-x-14 gap-y-9",
          next.length > 0 && "lg:grid-cols-2",
        )}
      >
        {next.length > 0 && (
          <Panel title={t("next")} aside={over} flush>
            <ul>
              {next.map((finding) => (
                <FindingRow
                  key={keyOf(finding)}
                  finding={finding}
                  href={rounds(situationFilters(finding))}
                />
              ))}
            </ul>
          </Panel>
        )}
        <Strengths findings={findings} rounds={rounds} over={over} />
      </div>
    </>
  );
}

/** What works: three lines at most. */
async function Strengths({
  findings,
  rounds,
  over,
}: {
  findings: TeamFindings;
  rounds: ReturnType<typeof countedIn>;
  over: string;
}) {
  const t = await getTranslations("teamFindings");
  return (
    <Panel title={t("strengths")} aside={over} flush>
      {findings.strengths.length === 0 ? (
        <Quiet>{t("noStrengths")}</Quiet>
      ) : (
        <ul>
          {findings.strengths.slice(0, HOME_LINES).map((finding) => (
            <FindingRow
              key={keyOf(finding)}
              finding={finding}
              href={rounds(situationFilters(finding))}
            />
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** The head of the Stats page: every finding of the page's selection, with its interval. */
export async function StatsFindings({ slug, findings }: { slug: string; findings: TeamFindings }) {
  const t = await getTranslations("teamFindings");
  const rounds = countedIn(slug, findings);
  const groups = [
    { key: "workShort", found: findings.work, none: "noWork" },
    { key: "strengths", found: findings.strengths, none: "noStrengths" },
  ] as const;
  const found = stateOf(findings) === "found";
  return (
    <Panel title={t("standout")} aside={t("compared", { count: findings.compared })} flush>
      {found ? (
        <div className="grid grid-cols-1 gap-x-14 lg:grid-cols-2">
          {groups.map((group) => (
            <section
              key={group.key}
              aria-labelledby={`standout-${group.key}`}
              className="max-lg:border-t max-lg:border-line-soft max-lg:first:border-t-0"
            >
              <h3
                id={`standout-${group.key}`}
                className="pt-3 text-sm font-semibold text-muted-foreground"
              >
                {t(group.key)}
              </h3>
              {group.found.length === 0 ? (
                <Quiet>{t(group.none)}</Quiet>
              ) : (
                <ul>
                  {group.found.map((finding) => (
                    <FindingRow
                      key={keyOf(finding)}
                      finding={finding}
                      href={rounds(situationFilters(finding))}
                      detailed
                    />
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      ) : (
        <div className="py-3">
          <Nothing findings={findings} />
        </div>
      )}
      <Method findings={findings} className="border-t border-line-soft py-2" />
    </Panel>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="max-w-prose py-3 text-muted-foreground">{children}</p>;
}

function keyOf(of: TeamSituation): string {
  return [of.kind, of.map, of.side, of.site].join(":");
}
