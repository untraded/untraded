// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Bomb, Cloud, ExternalLink, Flame, type LucideIcon, Plus, X, Zap } from "lucide-react";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { removeLineup, removeLineupClip } from "@/app/teams/stratbook-actions";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { CopyCommand } from "@/components/copy-command";
import { FilterLinks } from "@/components/filter-links";
import { HiddenFields } from "@/components/hidden-fields";
import { ClipUpload } from "@/components/stratbook/clip-upload";
import { LineupForm } from "@/components/stratbook/lineup-form";
import { LineupVideo } from "@/components/stratbook/lineup-video";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { ClipList, Lineup } from "@/lib/api";
import { cn } from "@/lib/cn";
import { bytes, dateTime, mapName } from "@/lib/format";
import {
  CLIP_MAX_BYTES,
  CLIP_MAX_SECONDS,
  CLIP_SEND_ERRORS,
  cleanSetpos,
  cleanVideoUrl,
  clipRefusal,
  clipRejection,
  clipSrc,
  filterLineups,
  GRENADES,
  type Grenade,
  LINEUP_ERRORS,
  type LineupFields,
  oneForm,
  SIDES,
  SITES,
  type StratbookView,
  stratbookHref,
  THROWS,
  TITLE_MAX,
  videoHost,
} from "@/lib/stratbook";

type T = Awaited<ReturnType<typeof getTranslations<"stratbook">>>;

const GRENADE_ICONS: Record<Grenade, LucideIcon> = {
  smoke: Cloud,
  flash: Zap,
  molotov: Flame,
  he: Bomb,
};
const TAG =
  "inline-flex h-5 items-center rounded-sm border border-border px-1.5 text-[0.6875rem] font-medium whitespace-nowrap";

/** A lineup's side, site and grenade as small tags; the side keeps its colour and its letters. */
function Tags({ lineup, t }: { lineup: Lineup; t: T }) {
  return (
    <>
      <span
        className={cn(
          TAG,
          lineup.side === "CT" ? "border-side-ct/50 text-side-ct" : "border-side-t/50 text-side-t",
        )}
      >
        {t(`sides.${lineup.side}`)}
      </span>
      <span className={TAG}>{t(`sites.${lineup.site}`)}</span>
      <span className={TAG}>{t(`grenades.${lineup.grenade}`)}</span>
    </>
  );
}

/** A lineup in the list: its clip's thumbnail (or its grenade's icon), its title, its tags and
 * how it is thrown. The whole card is the link that opens it. */
function LineupCard({
  lineup,
  slug,
  view,
  open,
  canEdit,
  t,
}: {
  lineup: Lineup;
  slug: string;
  view: StratbookView;
  open: boolean;
  canEdit: boolean;
  t: T;
}) {
  const Icon = GRENADE_ICONS[lineup.grenade] ?? Cloud;
  const clip = lineup.clip;
  const thumbnail =
    clip?.status === "ready" && clip.has_thumbnail ? clipSrc(slug, clip.id, "thumbnail") : null;
  // What became of a clip matters to who sends them; a reader sees a clip once it plays.
  const clipNote =
    clip?.status === "ready"
      ? t("lineups.hasClip")
      : clip?.status === "pending"
        ? t("lineups.clipPending")
        : clip?.status === "rejected" && canEdit
          ? t("lineups.clipRejected")
          : t("lineups.noClip");
  return (
    <li>
      <Link
        href={`${stratbookHref(slug, { ...view, lineup: lineup.id, form: null })}#lineup`}
        aria-current={open ? "true" : undefined}
        className={cn(
          "relative flex h-full items-start gap-3 rounded-md border border-border bg-card p-2.5 hover:border-muted-foreground",
          "aria-[current=true]:border-highlight aria-[current=true]:bg-highlight-soft",
          // The open lineup also has a bar on its left edge: a shape, not only a colour.
          "aria-[current=true]:before:absolute aria-[current=true]:before:inset-y-2 aria-[current=true]:before:left-0 aria-[current=true]:before:w-[3px] aria-[current=true]:before:rounded-full aria-[current=true]:before:bg-highlight forced-colors:aria-[current=true]:before:bg-[CanvasText]",
        )}
      >
        <span className="relative flex aspect-video w-28 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-line-soft bg-background text-muted-foreground">
          {thumbnail ? (
            // biome-ignore lint/performance/noImgElement: the API's own thumbnail, behind the session: nothing for the image optimizer
            <img
              src={thumbnail}
              alt=""
              loading="lazy"
              decoding="async"
              className="size-full object-cover"
            />
          ) : (
            <Icon aria-hidden="true" className="size-6" />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="text-sm leading-snug font-medium break-words">{lineup.title}</span>
          <span className="flex flex-wrap items-center gap-1">
            <Tags lineup={lineup} t={t} />
          </span>
          <span className="text-xs text-muted-foreground">
            {t(`throws.${lineup.throw}`)}
            {clip?.status !== "ready" && ` · ${clipNote}`}
            {clip?.status === "ready" && <span className="sr-only"> · {clipNote}</span>}
            {open && <span className="sr-only"> · {t("lineups.open")}</span>}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** A line of the detail: what it is, then its text (or that none was given). */
function Line({ label, text, empty }: { label: string; text: string; empty: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={cn("text-sm break-words", !text && "text-muted-foreground")}>
        {text || empty}
      </dd>
    </div>
  );
}

/**
 * A lineup, open: its clip in the browser's player, where to stand and what to aim at, how to
 * throw, the `setpos` command to copy, the external video as a link in a new tab (never embedded)
 * and who wrote it. A member who edits the stratbook also gets its controls: edit, delete, and
 * the clip to send, replace or remove.
 */
async function LineupDetail({
  lineup,
  slug,
  view,
  canEdit,
  clips,
  t,
}: {
  lineup: Lineup;
  slug: string;
  view: StratbookView;
  canEdit: boolean;
  /** The team's clips, read for a member who edits only: `null` when the API cannot give them. */
  clips: ClipList | null;
  t: T;
}) {
  const [locale, timeZone] = await Promise.all([getLocale() as Promise<Locale>, getTimeZone()]);
  const clip = lineup.clip;
  const video = clip?.status === "ready" ? clipSrc(slug, clip.id) : null;
  const poster = clip?.status === "ready" && clip.has_thumbnail ? clip.id : null;
  // Read again here, whatever the API kept: the command goes to the clipboard and the game's
  // console, the address to a link.
  const setpos = lineup.setpos ? cleanSetpos(lineup.setpos) : null;
  const videoUrl = lineup.video_url ? cleanVideoUrl(lineup.video_url) : null;
  const host = videoUrl ? videoHost(videoUrl) : null;
  const ids = { slug, map: lineup.map, id: lineup.id };
  const maxBytes = clips?.max_clip_bytes ?? CLIP_MAX_BYTES;
  const maxSeconds = clips?.max_seconds ?? CLIP_MAX_SECONDS;
  const max = bytes(maxBytes, locale);
  const closed = clipRefusal(clips);
  const clipErrors = Object.fromEntries(
    CLIP_SEND_ERRORS.map((key) => [key, t(`clip.errors.${key}`, { max, seconds: maxSeconds })]),
  ) as Record<(typeof CLIP_SEND_ERRORS)[number], string>;
  const rejected = clip?.status === "rejected";
  return (
    <div id="lineup" className="scroll-mt-4">
      <Panel
        title={<span className="break-words">{lineup.title}</span>}
        aside={
          <Link
            href={`${stratbookHref(slug, { ...view, lineup: null, form: null })}#lineups`}
            aria-label={t("lineups.close")}
            title={t("lineups.close")}
            className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
          >
            <X aria-hidden="true" />
          </Link>
        }
        bodyClassName="flex flex-col gap-4"
      >
        {video && (
          <LineupVideo
            key={clip?.id}
            src={video}
            poster={poster && clipSrc(slug, poster, "thumbnail")}
            label={t("clip.player", { title: lineup.title })}
            unplayable={t("clip.unplayable")}
          />
        )}
        {clip?.status === "pending" && (
          <p
            role="status"
            className="rounded-md border border-dashed border-border bg-background px-3 py-2.5 text-sm text-muted-foreground"
          >
            {t("clip.pending")}
          </p>
        )}
        {rejected && canEdit && (
          <p className="rounded-md border border-border border-l-[3px] border-l-loss bg-background px-3 py-2 text-sm">
            <strong className="font-semibold">{t("clip.rejectedTitle")}.</strong>{" "}
            {t(
              `clip.rejected.${clipRejection(clips?.items.find((i) => i.id === clip.id)?.reason)}`,
            )}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <Tags lineup={lineup} t={t} />
          <span className="text-[0.8125rem] text-muted-foreground">
            {t(`throws.${lineup.throw}`)}
          </span>
        </div>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Line label={t("detail.from")} text={lineup.from_text} empty={t("detail.empty")} />
          <Line label={t("detail.aim")} text={lineup.aim_text} empty={t("detail.empty")} />
        </dl>

        {setpos && (
          <div className="flex flex-col gap-1">
            <p className="text-xs font-medium text-muted-foreground">{t("detail.setpos")}</p>
            <CopyCommand command={setpos} copy={t("detail.copy")} />
            <p className="text-xs text-muted-foreground">{t("detail.setposHint")}</p>
          </div>
        )}

        {videoUrl && host && (
          <p className="text-sm">
            <a
              href={videoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-link underline underline-offset-3"
            >
              <span className="break-all">{t("detail.videoOpen", { host })}</span>
              <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="sr-only">({t("detail.newTab")})</span>
            </a>
          </p>
        )}

        <p className="text-xs text-muted-foreground">
          {t("detail.by", { name: lineup.author_name ?? t("detail.formerMember") })}
          {" · "}
          {t("detail.updated", { date: dateTime(lineup.updated_at, locale, timeZone) })}
        </p>

        {canEdit && (
          <div className="flex flex-col gap-3 border-t border-line-soft pt-3.5">
            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">{t("clip.title")}</h3>
              {!clip && <p className="text-sm text-muted-foreground">{t("clip.none")}</p>}
              <ClipUpload
                key={lineup.id}
                slug={slug}
                map={lineup.map}
                lineupId={lineup.id}
                title={lineup.title}
                maxBytes={maxBytes}
                maxSeconds={maxSeconds}
                closed={closed && clipErrors[closed]}
                locale={locale}
                labels={{
                  choose: clip ? t("clip.replace") : t("clip.add"),
                  hint: `${t("clip.limits", { max, seconds: maxSeconds })}${
                    clip ? ` ${t("clip.replaceHint")}` : ""
                  }`,
                  file: t("clip.file"),
                  send: t("clip.send"),
                  cancel: t("clip.cancel"),
                  forget: t("clip.forget"),
                  progress: t.raw("clip.progress") as string,
                  attaching: t("clip.attaching"),
                  sent: t("clip.sent"),
                  aborted: t("clip.aborted"),
                  errors: clipErrors,
                  lineupErrors: lineupErrors(t),
                }}
              />
              {clip && (
                <form action={removeLineupClip}>
                  <HiddenFields values={ids} />
                  <ConfirmSubmit
                    size="sm"
                    label={t("clip.remove")}
                    question={t("clip.removeQuestion")}
                    confirm={t("clip.removeYes")}
                    cancel={t("detail.cancel")}
                  />
                </form>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-3.5">
              <Link
                href={`${stratbookHref(slug, { ...oneForm(view), lineup: lineup.id, form: "edit" })}#lineup`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {t("detail.edit")}
              </Link>
              <form action={removeLineup}>
                <HiddenFields values={ids} />
                <ConfirmSubmit
                  size="sm"
                  label={t("detail.delete")}
                  question={t("detail.deleteQuestion")}
                  confirm={t("detail.deleteYes")}
                  cancel={t("detail.cancel")}
                />
              </form>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}

function lineupErrors(t: T) {
  return Object.fromEntries(LINEUP_ERRORS.map((key) => [key, t(`errors.${key}`)])) as Record<
    (typeof LINEUP_ERRORS)[number],
    string
  >;
}

/** The lineup's form in its panel: a new lineup on the page's map, or the open one's. */
function FormPanel({
  slug,
  view,
  lineup,
  t,
}: {
  slug: string;
  view: StratbookView;
  lineup: Lineup | null;
  t: T;
}) {
  const initial: LineupFields = lineup
    ? {
        map: lineup.map,
        side: lineup.side,
        site: lineup.site,
        grenade: lineup.grenade,
        throw: lineup.throw,
        title: lineup.title,
        from_text: lineup.from_text,
        aim_text: lineup.aim_text,
        setpos: lineup.setpos ?? "",
        video_url: lineup.video_url ?? "",
      }
    : {
        map: view.map,
        // A new lineup starts from the filters in place: it shows in the list once written.
        side: view.side ?? "T",
        site: view.site ?? "A",
        grenade: view.grenade ?? "smoke",
        throw: "stand",
        title: "",
        from_text: "",
        aim_text: "",
        setpos: "",
        video_url: "",
      };
  const word = t as unknown as (key: string) => string;
  const pick = <K extends string>(group: string, keys: readonly K[]) =>
    Object.fromEntries(keys.map((key) => [key, word(`${group}.${key}`)])) as Record<K, string>;
  return (
    <div id="lineup" className="scroll-mt-4">
      <Panel
        title={lineup ? t("form.edit") : t("form.new")}
        aside={t("form.map", { map: mapName(view.map) })}
      >
        <LineupForm
          key={lineup?.id ?? "new"}
          slug={slug}
          lineupId={lineup?.id}
          initial={initial}
          cancelHref={`${stratbookHref(slug, { ...view, lineup: lineup?.id ?? null, form: null })}#${
            lineup ? "lineup" : "lineups"
          }`}
          labels={{
            title: t("form.title"),
            titleHint: t("form.titleHint", { max: TITLE_MAX }),
            side: t("form.side"),
            site: t("form.site"),
            grenade: t("form.grenade"),
            throw: t("form.throw"),
            from: t("form.from"),
            fromHint: t("form.fromHint"),
            aim: t("form.aim"),
            aimHint: t("form.aimHint"),
            setpos: t("form.setpos"),
            setposHint: t("form.setposHint"),
            videoUrl: t("form.videoUrl"),
            videoUrlHint: t("form.videoUrlHint"),
            clipHint: lineup ? null : t("form.clipHint"),
            submit: lineup ? t("form.save") : t("form.create"),
            cancel: t("form.cancel"),
            sides: pick("sides", SIDES),
            sites: pick("sites", SITES),
            grenades: pick("grenades", GRENADES),
            throws: pick("throws", THROWS),
            errors: lineupErrors(t),
          }}
        />
      </Panel>
    </div>
  );
}

/**
 * The lineups of a map, one block of the stratbook's page: filters by side, site and grenade
 * (links, kept in the address), the lineups as cards with their clip's thumbnail, and beside them
 * the one that is open, or its form. Nothing is open: the cards take the whole width. On a
 * phone the open lineup comes under the list, and its link scrolls to it.
 */
export async function LineupsBlock({
  slug,
  view,
  lineups,
  canEdit,
  clips,
}: {
  slug: string;
  view: StratbookView;
  /** Every lineup of the map, latest first. */
  lineups: Lineup[];
  canEdit: boolean;
  clips: ClipList | null;
}) {
  const t = await getTranslations("stratbook");
  const shown = filterLineups(lineups, view);
  const open = view.lineup ? (lineups.find((l) => l.id === view.lineup) ?? null) : null;
  const form = canEdit ? view.form : null;
  const beside = form === "new" || open !== null;
  const filtered = view.side !== null || view.site !== null || view.grenade !== null;
  const map = mapName(view.map);
  // A filter closes the open lineup: it may no longer be in the list.
  const filter = (change: Partial<StratbookView>) =>
    stratbookHref(slug, { ...view, lineup: null, form: null, ...change });
  const word = t as unknown as (key: string) => string;
  const choices = <K extends string>(
    key: "side" | "site" | "grenade",
    all: string,
    group: string,
    values: readonly K[],
  ) => [
    { key: "all", label: all, href: filter({ [key]: null }), current: view[key] === null },
    ...values.map((value) => ({
      key: value,
      label: word(`${group}.${value}`),
      href: filter({ [key]: value }),
      current: view[key] === value,
    })),
  ];
  return (
    <section
      id="lineups"
      aria-label={t("lineups.title")}
      className={cn(
        "grid scroll-mt-4 items-start gap-4",
        beside && "lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]",
      )}
    >
      <Panel
        title={t("lineups.title")}
        aside={
          <>
            {lineups.length > 0 && (
              <span className="tabular-nums">
                {t("lineups.count", { shown: shown.length, total: lineups.length })}
              </span>
            )}
            {canEdit && (
              <Link
                href={`${stratbookHref(slug, { ...oneForm(view), lineup: null, form: "new" })}#lineup`}
                className={buttonVariants({ size: "sm" })}
              >
                <Plus aria-hidden="true" />
                {t("lineups.add")}
              </Link>
            )}
          </>
        }
        flush
      >
        {lineups.length > 0 && (
          <nav
            aria-label={t("lineups.filters")}
            className="flex flex-col gap-2 border-b border-line-soft px-3.5 py-3"
          >
            <FilterLinks
              label={t("lineups.side")}
              choices={choices("side", t("lineups.allSides"), "sides", SIDES)}
            />
            <FilterLinks
              label={t("lineups.site")}
              choices={choices("site", t("lineups.allSites"), "sites", SITES)}
            />
            <FilterLinks
              label={t("lineups.grenade")}
              choices={choices("grenade", t("lineups.allGrenades"), "grenades", GRENADES)}
            />
          </nav>
        )}
        {view.lineup && !open && (
          <p role="status" className="border-b border-line-soft px-3.5 py-2.5 text-sm">
            {t("lineups.gone")}
          </p>
        )}
        {shown.length === 0 ? (
          <p className="max-w-prose px-3.5 py-4 text-sm text-muted-foreground">
            {lineups.length === 0 ? (
              canEdit ? (
                t("lineups.emptyEdit", { map, seconds: clips?.max_seconds ?? CLIP_MAX_SECONDS })
              ) : (
                t("lineups.emptyRead", { map })
              )
            ) : (
              <>
                {t("lineups.emptyFilters", { map })}{" "}
                <Link
                  href={filter({ side: null, site: null, grenade: null })}
                  className="text-link underline underline-offset-3"
                >
                  {t("lineups.clearFilters")}
                </Link>
              </>
            )}
          </p>
        ) : (
          <ul
            className={cn(
              "grid gap-2 p-2.5",
              !beside && "sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4",
            )}
          >
            {shown.map((lineup) => (
              <LineupCard
                key={lineup.id}
                lineup={lineup}
                slug={slug}
                view={view}
                open={open?.id === lineup.id}
                canEdit={canEdit}
                t={t}
              />
            ))}
          </ul>
        )}
        {filtered && shown.length > 0 && shown.length < lineups.length && (
          <p className="border-t border-line-soft px-3.5 py-2.5 text-[0.8125rem]">
            <Link
              href={filter({ side: null, site: null, grenade: null })}
              className="text-link underline underline-offset-3"
            >
              {t("lineups.clearFilters")}
            </Link>
          </p>
        )}
      </Panel>
      {form === "new" ? (
        <FormPanel slug={slug} view={view} lineup={null} t={t} />
      ) : open && form === "edit" ? (
        <FormPanel slug={slug} view={view} lineup={open} t={t} />
      ) : open ? (
        <LineupDetail lineup={open} slug={slug} view={view} canEdit={canEdit} clips={clips} t={t} />
      ) : null}
    </section>
  );
}
