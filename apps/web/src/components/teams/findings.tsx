// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { TeamFinding, TeamFindings, TeamSituation } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, number, signed } from "@/lib/format";
import { HOME_LINES, shares, situationFilters, stateOf } from "@/lib/team-findings";
import { countedIn } from "@/lib/team-rounds";
import { statsHref } from "@/lib/team-stats";
import { teamHref } from "@/lib/teams";

const METHOD = "https://github.com/untraded/untraded/blob/main/docs/team-findings.md";
const QUIET =
  "underline decoration-muted-foreground underline-offset-3 hover:text-foreground hover:decoration-foreground";

type T = Awaited<ReturnType<typeof getTranslations<"teamFindings">>>;

/** A situation in words: "T side on Dust2", "Pistol rounds". */
function nameOf(t: T, of: TeamSituation): string {
  return t(`situation.${of.kind}`, {
    map: of.map ? mapName(of.map) : "",
    side: of.side ?? "",
    site: of.site ?? "",
  });
}

/**
 * One finding: the situation, the share of its rounds won beside what it is compared with, and the
 * way to those very rounds. `main` gives it the page's yellow button; `detailed`, under a title of
 * its own, adds the interval of the gap and how many matches it is over.
 */
async function FindingRow({
  finding,
  href,
  main = false,
  detailed = false,
}: {
  finding: TeamFinding;
  href: string | null;
  main?: boolean;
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
  const against =
    finding.against === "even" || finding.kind === "pistol" || finding.kind === "full_buys"
      ? "even"
      : finding.kind;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-line-soft px-3.5 py-3 first:border-t-0">
      <div className="min-w-0 flex-1 basis-56">
        <Heading className="text-[0.9375rem] leading-snug font-semibold">{name}</Heading>
        <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">
          {t.rich("share", {
            rate: number(here, locale),
            b: (chunks) => <b className="font-semibold text-foreground">{chunks}</b>,
          })}
          {", "}
          {t(`against.${against}`, { rate: number(reference, locale), side: finding.side ?? "" })}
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
          className={cn(buttonVariants({ variant: main ? "default" : "outline" }), "max-sm:w-full")}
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
    <div className="flex max-w-prose flex-col gap-1.5 text-sm text-muted-foreground">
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
      <summary className="w-fit cursor-pointer rounded-sm py-1 underline decoration-dotted underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        {t("method")}
      </summary>
      <div className="mt-1 flex max-w-[78ch] flex-col gap-1.5 pb-1">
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
 * The head of a team's home: what to work on (three lines at most, the first with the page's main
 * button) beside what works. Without anything beyond chance, or enough rounds, one panel says so.
 */
export async function HomeFindings({
  slug,
  findings,
  sends,
}: {
  slug: string;
  findings: TeamFindings;
  /** The member may send the team's matches: what a team without any needs first. */
  sends: boolean;
}) {
  const [t, stats] = await Promise.all([
    getTranslations("teamFindings"),
    getTranslations("teamStats"),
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
  if (stateOf(findings) !== "found") {
    return (
      <Panel title={t("work")} aside={over}>
        <Nothing findings={findings} waiting />
        {findings.matches > 0 && <p className="mt-2.5 text-[0.8125rem]">{all}</p>}
        {sends && stateOf(findings) === "empty" && (
          <Link
            href={teamHref(slug, "upload")}
            className={cn(buttonVariants(), "mt-3 max-sm:w-full")}
          >
            {t("send")}
          </Link>
        )}
        {findings.compared > 0 && <Method findings={findings} className="mt-1" />}
      </Panel>
    );
  }
  return (
    <>
      <Panel title={t("work")} aside={over} flush>
        {work.length === 0 ? (
          <Quiet>{t("noWork")}</Quiet>
        ) : (
          <ul>
            {work.slice(0, HOME_LINES).map((finding, i) => (
              <FindingRow
                key={keyOf(finding)}
                finding={finding}
                href={rounds(situationFilters(finding))}
                main={i === 0}
              />
            ))}
          </ul>
        )}
        <div className="flex flex-col gap-1 border-t border-line-soft px-3.5 py-2">
          <p className="py-1 text-[0.8125rem]">{all}</p>
          {findings.pending > 0 && (
            <p className="text-xs text-muted-foreground">
              {stats("pending", { count: findings.pending })}
            </p>
          )}
          <Method findings={findings} />
        </div>
      </Panel>
      <Panel title={t("strengths")} aside={over} flush>
        {strengths.length === 0 ? (
          <Quiet>{t("noStrengths")}</Quiet>
        ) : (
          <ul>
            {strengths.slice(0, HOME_LINES).map((finding) => (
              <FindingRow
                key={keyOf(finding)}
                finding={finding}
                href={rounds(situationFilters(finding))}
              />
            ))}
          </ul>
        )}
      </Panel>
    </>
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
        <div className="grid lg:grid-cols-2 lg:divide-x lg:divide-line-soft">
          {groups.map((group) => (
            <section
              key={group.key}
              aria-labelledby={`standout-${group.key}`}
              className="max-lg:border-t max-lg:border-line-soft max-lg:first:border-t-0"
            >
              <h3
                id={`standout-${group.key}`}
                className="px-3.5 pt-3 text-xs font-semibold text-muted-foreground"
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
        <div className="px-3.5 py-3">
          <Nothing findings={findings} />
        </div>
      )}
      <Method findings={findings} className="border-t border-line-soft px-3.5 py-2" />
    </Panel>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return <p className="max-w-prose px-3.5 py-3 text-sm text-muted-foreground">{children}</p>;
}

function keyOf(of: TeamSituation): string {
  return [of.kind, of.map, of.side, of.site].join(":");
}
