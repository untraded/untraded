// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Fragment, type ReactNode } from "react";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type {
  BuyRow,
  RoundCount,
  RoundFilters,
  TakeCount,
  TakeMap,
  TeamPlantBlock,
  TeamSiteRow,
  TeamStats,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, number } from "@/lib/format";
import { countedIn, crossedBuys } from "@/lib/team-rounds";

/** Below this many rounds a rate is shown, but neither drawn as a bar nor tinted: a team's
 * samples are small, and 3 of 4 says little. */
export const MIN_ROUNDS = 10;

/** The rate of a count, 0 to 1; null without a round. */
export function rate(count: RoundCount): number | null {
  return count.rounds > 0 ? count.won / count.rounds : null;
}

function percentOf(value: number | null, locale: Locale): string {
  return value === null ? "–" : `${number(value * 100, locale)} %`;
}

/** The rounds a number counts, as the address of their list (`countedIn`). */
type RoundsOf = (about: Partial<RoundFilters>) => string | null;

/** A count of rounds, opening the list of those very rounds when there are some. */
function CountLink({
  href,
  rounds,
  title,
  children,
}: {
  href: string | null;
  rounds: number;
  /** What the link does, for screen readers and on hover. */
  title: string;
  children: ReactNode;
}) {
  if (rounds === 0 || href === null) return children;
  return (
    <Link
      href={href}
      title={title}
      // The list is not worth fetching ahead for every number of the page.
      prefetch={false}
      className="underline decoration-muted-foreground/50 underline-offset-3 hover:text-foreground hover:decoration-current"
    >
      {children}
      <span className="sr-only">, {title}</span>
    </Link>
  );
}

/**
 * One line of a success table: a name, "won of rounds", a bar of the rate, the rate. The count
 * opens the list of its rounds (`href`). A rate on fewer than `MIN_ROUNDS` rounds keeps its numbers
 * but loses its bar, and says so in words: never the colour alone.
 */
async function RateRow({
  name,
  count,
  href,
}: {
  name: ReactNode;
  count: RoundCount;
  href: string | null;
}) {
  const [t, locale] = await Promise.all([
    getTranslations("teamStats"),
    getLocale() as Promise<Locale>,
  ]);
  const value = rate(count);
  const enough = count.rounds >= MIN_ROUNDS;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto_3rem] items-center gap-x-3 border-t border-line-soft py-1.5 text-sm first:border-t-0 sm:grid-cols-[minmax(5.5rem,1fr)_auto_minmax(2.5rem,1fr)_3rem]">
      <span className="min-w-0 truncate">{name}</span>
      <span className="text-right text-xs text-muted-foreground tabular-nums">
        <CountLink href={href} rounds={count.rounds} title={t("seeRounds")}>
          {t("won", { won: count.won, rounds: count.rounds })}
        </CountLink>
        {!enough && count.rounds > 0 && <span className="block">{t("few")}</span>}
      </span>
      {/* Too few rounds: no track either, which would read as 0 %. */}
      <span aria-hidden="true" className="hidden sm:block">
        {enough && value !== null && (
          <span className="block h-2 overflow-hidden rounded-full bg-muted">
            <span
              className="block h-full rounded-full bg-foreground/70"
              style={{ width: `${value * 100}%` }}
            />
          </span>
        )}
      </span>
      <span
        className={
          enough
            ? "text-right font-semibold tabular-nums"
            : "text-right text-muted-foreground tabular-nums"
        }
      >
        {percentOf(value, locale)}
      </span>
    </li>
  );
}

/** A panel's link to how its numbers are computed, named after the panel for screen readers
 * (the page has five of them). */
async function How({ metric, of }: { metric: string; of: string }) {
  const t = await getTranslations("teamStats");
  return (
    <Link href={`/formulas/${metric}`} className="text-link underline underline-offset-3">
      {t("how")}
      <span className="sr-only">{`, ${of}`}</span>
    </Link>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return <h3 className="mt-3 mb-0.5 text-xs font-medium text-muted-foreground">{children}</h3>;
}

async function PlantPanel({
  title,
  metric,
  block,
  side,
  rounds,
}: {
  title: string;
  metric: string;
  block: TeamPlantBlock;
  side: "CT" | "T";
  rounds: RoundsOf;
}) {
  const t = await getTranslations("teamStats");
  return (
    <Panel title={title} aside={<How metric={metric} of={title} />}>
      <p className="mb-2 text-xs text-muted-foreground">{t("plantHint")}</p>
      {block.rounds === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noPlant")}</p>
      ) : (
        <>
          <ul>
            <RateRow
              name={<span className="font-medium">{t("allPlants")}</span>}
              count={block}
              href={rounds({ side, plant: "any" })}
            />
          </ul>
          <Sub>{t("bySituation")}</Sub>
          <ul>
            {block.by_situation.map((s) => (
              <RateRow
                key={`${s.us}v${s.them}`}
                name={
                  <>
                    <span aria-hidden="true" className="tabular-nums">
                      {s.us}v{s.them}
                    </span>
                    <span className="sr-only">{t("situation", { us: s.us, them: s.them })}</span>
                  </>
                }
                count={s}
                href={rounds({ side, situation: `${s.us}v${s.them}` })}
              />
            ))}
          </ul>
          <Sub>{t("bySite")}</Sub>
          <ul>
            {block.by_site.map((s) => (
              <RateRow
                key={s.site}
                name={t(`site.${s.site}`)}
                count={s}
                href={rounds({ side, plant: s.site })}
              />
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

/** One cell of a table of rates: the rate over "won/rounds", which opens the list of those rounds. A
 * rate on fewer than `MIN_ROUNDS` rounds stays pale, as in the lines of the other panels. */
async function RateCell({ count, href }: { count: RoundCount | undefined; href: string | null }) {
  const [t, locale] = await Promise.all([
    getTranslations("teamStats"),
    getLocale() as Promise<Locale>,
  ]);
  if (!count || count.rounds === 0) {
    return <td className="px-1 py-1 text-right text-muted-foreground">–</td>;
  }
  const enough = count.rounds >= MIN_ROUNDS;
  return (
    <td className="px-1 py-1 text-right">
      <span className={cn("block", enough ? "font-semibold" : "text-muted-foreground")}>
        {percentOf(rate(count), locale)}
      </span>
      <span className="block text-xs text-muted-foreground">
        <CountLink href={href} rounds={count.rounds} title={t("seeRounds")}>
          <span aria-hidden="true">
            {count.won}/{count.rounds}
          </span>
          <span className="sr-only">{t("won", { won: count.won, rounds: count.rounds })}</span>
        </CountLink>
        {!enough && <span className="sr-only">{`, ${t("few")}`}</span>}
      </span>
    </td>
  );
}

/** The team's T rounds by map (rows) and site of the plant (columns). The rounds planted on no
 * named site only have a column when there are some. */
async function SitesTable({ sites, rounds }: { sites: TeamSiteRow[]; rounds: RoundsOf }) {
  const t = await getTranslations("teamStats");
  const maps = [...new Set(sites.map((s) => s.map))];
  const columns = (["A", "B", "none", "unknown"] as const).filter(
    (site) => site !== "unknown" || sites.some((s) => s.site === site && s.rounds > 0),
  );
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that may scroll sideways must be reachable by keyboard
    <section aria-label={t("sites")} tabIndex={0} className="overflow-x-auto">
      <table className="w-full table-fixed text-sm tabular-nums">
        <caption className="sr-only">{t("sitesCaption")}</caption>
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th scope="col" className="w-[4.75rem] py-1 text-left font-medium sm:w-[6.5rem]">
              {t("map")}
            </th>
            {columns.map((site) => (
              <th key={site} scope="col" className="px-1 py-1 text-right align-bottom font-medium">
                {t(`site.${site}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {maps.map((map) => (
            <tr key={map} className="border-t border-line-soft">
              <th scope="row" className="py-1 text-left font-medium break-words">
                {mapName(map)}
              </th>
              {columns.map((site) => (
                <RateCell
                  key={site}
                  count={sites.find((s) => s.map === map && s.site === site)}
                  href={rounds({ map, side: "T", plant: site })}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Our buys (rows) against theirs (columns). */
async function AgainstBuys({ economy, rounds }: { economy: BuyRow[]; rounds: RoundsOf }) {
  const t = await getTranslations("teamStats");
  const buys = crossedBuys(economy);
  if (buys.length === 0) return null;
  return (
    <>
      <Sub>{t("against")}</Sub>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that may scroll sideways must be reachable by keyboard */}
      <section aria-label={t("against")} tabIndex={0} className="overflow-x-auto">
        <table className="w-full table-fixed text-sm tabular-nums">
          <caption className="sr-only">{t("againstCaption")}</caption>
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="w-[4.75rem] py-1 text-left font-medium sm:w-[6.5rem]">
                <span aria-hidden="true">{t("againstCorner")}</span>
                <span className="sr-only">{t("againstCornerSr")}</span>
              </th>
              {buys.map((buy) => (
                <th key={buy} scope="col" className="px-1 py-1 text-right font-medium">
                  {t(`buysShort.${buy}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {buys.map((buy) => {
              const row = economy.find((e) => e.buy === buy);
              return (
                <tr key={buy} className="border-t border-line-soft">
                  <th scope="row" className="py-1 text-left font-medium">
                    {t(`buysShort.${buy}`)}
                  </th>
                  {buys.map((enemy) => (
                    <RateCell
                      key={enemy}
                      count={row?.against?.find((a) => a.buy === enemy)}
                      href={rounds({ buy, enemyBuy: enemy })}
                    />
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </>
  );
}

/** Who trades whom: rows are the players who trade, columns those whose death they trade. A
 * cell is tinted by its count only when its column's player died at least `MIN_ROUNDS` times;
 * the count is always written. */
async function TradeNetwork({ stats }: { stats: TeamStats }) {
  const [t, locale] = await Promise.all([
    getTranslations("teamStats"),
    getLocale() as Promise<Locale>,
  ]);
  const { players, links } = stats.trades;
  const counts = new Map(links.map((l) => [`${l.trader}:${l.victim}`, l.count]));
  const most = Math.max(1, ...links.map((l) => l.count));
  const window = stats.trade_window_s ?? 5;
  return (
    <Panel title={t("trades")} aside={<How metric="team.trades" of={t("trades")} />}>
      <p className="mb-2 max-w-prose text-xs text-muted-foreground">
        {t("tradesHint", { window: number(window, locale) })}
      </p>
      {players.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noTrades")}</p>
      ) : (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that may scroll sideways must be reachable by keyboard
        <section aria-label={t("trades")} tabIndex={0} className="overflow-x-auto">
          <table className="w-full min-w-[24rem] text-sm tabular-nums">
            <caption className="sr-only">{t("tradesCaption")}</caption>
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="px-2 py-1.5 text-left font-medium">
                  <span aria-hidden="true">{t("trader")}</span>
                  <span className="sr-only">{t("traderSr")}</span>
                </th>
                {players.map((p) => (
                  <th key={p.steam_id} scope="col" className="px-2 py-1.5 text-center font-medium">
                    <span title={p.name} className="block max-w-[6rem] truncate">
                      {p.name}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {players.map((row) => (
                <tr key={row.steam_id}>
                  <th scope="row" className="px-2 py-1 text-left font-semibold">
                    <span title={row.name} className="block max-w-[8rem] truncate">
                      {row.name}
                    </span>
                  </th>
                  {players.map((col) => {
                    const count = counts.get(`${row.steam_id}:${col.steam_id}`) ?? 0;
                    const tinted = col.deaths >= MIN_ROUNDS && count > 0;
                    return (
                      <td key={col.steam_id} className="p-0.5 text-center">
                        <span
                          title={t("cell", { trader: row.name, victim: col.name, count })}
                          className={
                            count === 0
                              ? "block rounded-sm py-1.5 text-muted-foreground"
                              : "block rounded-sm py-1.5"
                          }
                          style={
                            tinted
                              ? {
                                  backgroundColor: `color-mix(in srgb, var(--foreground) ${Math.round((count / most) * 26) + 4}%, transparent)`,
                                }
                              : undefined
                          }
                        >
                          {count}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line-soft text-xs text-muted-foreground">
                <th scope="row" className="px-2 py-1.5 text-left font-medium">
                  {t("tradedDeaths")}
                </th>
                {players.map((p) => (
                  <td key={p.steam_id} className="px-2 py-1.5 text-center">
                    {t("won", { won: p.traded, rounds: p.deaths })}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </section>
      )}
    </Panel>
  );
}

/** Below this many rounds a take row is greyed: the API gives no gap under it either. */
export const TAKE_MIN_ROUNDS = 20;

/** Whether the 95 % interval of a take's gap to the map's other T rounds excludes zero. */
export function takeVerdict(count: TakeCount): "above" | "below" | null {
  if (count.rounds < TAKE_MIN_ROUNDS || !count.gap) return null;
  if (count.gap[0] > 0) return "above";
  if (count.gap[1] < 0) return "below";
  return null;
}

/**
 * One line of the takes: like `RateRow`, with a depth (site, then before or after 0:40, then
 * with smokes) and a verdict. Under `TAKE_MIN_ROUNDS` the whole line is greyed and says so in
 * words: shown on a site's line, for screen readers only below it (the panel's hint gives the
 * rule once); a rate is tinted only with a verdict, which is also written, never the colour alone.
 */
async function TakeRow({
  name,
  context,
  count,
  verdict = null,
  depth,
}: {
  name: string;
  /** What a screen reader hears before the name, the line's parents: "Take A, before 0:40". */
  context?: string;
  count: RoundCount;
  verdict?: "above" | "below" | null;
  depth: 0 | 1 | 2;
}) {
  const [t, locale] = await Promise.all([
    getTranslations("teamStats"),
    getLocale() as Promise<Locale>,
  ]);
  const value = rate(count);
  const enough = count.rounds >= TAKE_MIN_ROUNDS;
  const tone = verdict === "above" ? "text-win" : verdict === "below" ? "text-loss" : "";
  const bar = verdict === "above" ? "bg-win" : verdict === "below" ? "bg-loss" : "bg-foreground/70";
  return (
    <li
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto_3rem] items-center gap-x-3 border-t border-line-soft py-1.5 text-sm first:border-t-0 sm:grid-cols-[minmax(7rem,1fr)_auto_minmax(2.5rem,1fr)_3rem]",
        !enough && "text-muted-foreground",
      )}
    >
      <span
        className={cn(
          "min-w-0 truncate",
          depth === 0 && "font-medium",
          depth === 1 && "pl-3",
          depth === 2 && "pl-6 text-xs",
        )}
      >
        {context && <span className="sr-only">{`${context}, `}</span>}
        {name}
      </span>
      <span className="text-right text-xs text-muted-foreground tabular-nums">
        {t("won", { won: count.won, rounds: count.rounds })}
        {!enough &&
          (depth === 0 ? (
            <span className="block">{t("few")}</span>
          ) : (
            <span className="sr-only">{`, ${t("few")}`}</span>
          ))}
        {verdict && <span className={cn("block font-medium", tone)}>{t(verdict)}</span>}
      </span>
      <span aria-hidden="true" className="hidden sm:block">
        {enough && value !== null && (
          <span className="block h-2 overflow-hidden rounded-full bg-muted">
            <span
              className={cn("block h-full rounded-full", bar)}
              style={{ width: `${value * 100}%` }}
            />
          </span>
        )}
      </span>
      <span className={cn("text-right tabular-nums", enough && "font-semibold", tone)}>
        {percentOf(value, locale)}
      </span>
    </li>
  );
}

/** Before or after 0:40 on one site, then those with smokes when there are: their count, never
 * a "no smoke" line, and no verdict (the API gives no gap for them). */
async function TakeTiming({
  site,
  when,
  count,
}: {
  site: string;
  when: "early" | "late";
  count: TakeCount | null;
}) {
  const t = await getTranslations("teamStats");
  if (!count || count.rounds === 0) return null;
  return (
    <>
      <TakeRow name={t(when)} context={site} count={count} verdict={takeVerdict(count)} depth={1} />
      {count.smokes > 0 && (
        <TakeRow
          name={t("withSmokes")}
          context={`${site}, ${t(when)}`}
          count={{ rounds: count.smokes, won: count.smokes_won }}
          depth={2}
        />
      )}
    </>
  );
}

/** One map of the takes, folded: its name with its T rounds, then its sites. The browser keeps one
 * open at a time (the same `name`). A map whose every match still waits for its metrics says so. */
async function TakeMapBlock({ take, open }: { take: TakeMap; open: boolean }) {
  const [t, locale] = await Promise.all([
    getTranslations("teamStats"),
    getLocale() as Promise<Locale>,
  ]);
  if (take.rounds === 0) return <TakeMapNote map={take.map}>{t("takesPending")}</TakeMapNote>;
  return (
    <details name="takes" open={open} className="group border-t border-line-soft first:border-t-0">
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2.5 px-3.5 py-1.5 text-sm select-none hover:bg-muted [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <h3 className="font-semibold">{mapName(take.map)}</h3>
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {t("takesMap", { rounds: take.rounds, rate: percentOf(rate(take), locale) })}
        </span>
      </summary>
      <ul className="max-w-3xl px-3.5 pb-3 sm:pl-10">
        {take.sites.map((s) => {
          const site = t(`take.${s.site}`);
          return (
            <Fragment key={s.site}>
              <TakeRow name={site} count={s.all} verdict={takeVerdict(s.all)} depth={0} />
              <TakeTiming site={site} when="early" count={s.early} />
              <TakeTiming site={site} when="late" count={s.late} />
            </Fragment>
          );
        })}
      </ul>
    </details>
  );
}

/** A map without takes to show, and why. */
function TakeMapNote({ map, children }: { map: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-x-2.5 border-t border-line-soft px-3.5 py-1.5 text-sm first:border-t-0 sm:pl-10">
      <h3 className="font-semibold">{mapName(map)}</h3>
      <p className="ml-auto text-xs text-muted-foreground">{children}</p>
    </div>
  );
}

/** T takes per map (E10a): the site taken, before or after 0:40, with smokes. One map is open at a
 * time, first the one with the most T rounds. A map without zones gets a line saying so. */
async function TakesPanel({ takes, unavailable }: { takes: TakeMap[]; unavailable: string[] }) {
  const t = await getTranslations("teamStats");
  const most = takes.reduce<TakeMap | null>(
    (best, take) => (take.rounds > (best?.rounds ?? 0) ? take : best),
    null,
  );
  return (
    <Panel title={t("takes")} aside={<How metric="team.take_t" of={t("takes")} />} flush>
      <p className="max-w-prose px-3.5 pt-3 pb-2 text-xs text-muted-foreground">
        {t("takesHint", { min: TAKE_MIN_ROUNDS })}
      </p>
      {takes.length === 0 && unavailable.length === 0 ? (
        <p className="px-3.5 pb-3 text-sm text-muted-foreground">{t("noRounds")}</p>
      ) : (
        <div className="border-t border-line-soft">
          {takes.map((take) => (
            <TakeMapBlock key={take.map} take={take} open={take === most} />
          ))}
          {unavailable.map((map) => (
            <TakeMapNote key={map} map={map}>
              {t("takesUnavailable")}
            </TakeMapNote>
          ))}
        </div>
      )}
    </Panel>
  );
}

/** The team's tactical numbers: sites, post-plants and retakes, economy, T takes, trade
 * network. Every number of rounds opens their list, but for the takes: which rounds they are is
 * not kept, only how many per match; and the trades count deaths. */
export async function TeamStatsView({ slug, stats }: { slug: string; stats: TeamStats }) {
  const t = await getTranslations("teamStats");
  const rounds = countedIn(slug, stats);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t("sites")} aside={<How metric="team.site_t" of={t("sites")} />}>
          <p className="mb-2 text-xs text-muted-foreground">
            {t("sitesHint", { min: MIN_ROUNDS })}
          </p>
          {stats.sites.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noRounds")}</p>
          ) : (
            <SitesTable sites={stats.sites} rounds={rounds} />
          )}
        </Panel>
        <Panel title={t("economy")} aside={<How metric="team.buy" of={t("economy")} />}>
          <p className="mb-2 text-xs text-muted-foreground">{t("economyHint")}</p>
          <ul>
            {stats.economy.map((e) => (
              <RateRow
                key={e.buy}
                name={t(`buys.${e.buy}`)}
                count={e}
                href={rounds({ buy: e.buy })}
              />
            ))}
          </ul>
          <AgainstBuys economy={stats.economy} rounds={rounds} />
        </Panel>
        <PlantPanel
          title={t("postPlant")}
          metric="team.post_plant"
          block={stats.post_plant}
          side="T"
          rounds={rounds}
        />
        <PlantPanel
          title={t("retakes")}
          metric="team.retake"
          block={stats.retakes}
          side="CT"
          rounds={rounds}
        />
      </div>
      {stats.takes && (
        <TakesPanel takes={stats.takes} unavailable={stats.takes_unavailable ?? []} />
      )}
      <TradeNetwork stats={stats} />
    </div>
  );
}
