// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { CircleCheck, Crosshair, ExternalLink, OctagonX, Plus, User, X } from "lucide-react";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { attachPlanClip, removePlan, removePlanClip } from "@/app/teams/stratbook-actions";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { FilterLinks } from "@/components/filter-links";
import { HiddenFields } from "@/components/hidden-fields";
import { ClipUpload } from "@/components/stratbook/clip-upload";
import { LineupVideo } from "@/components/stratbook/lineup-video";
import { PlanForm, type PlanInitial, type RowLabels } from "@/components/stratbook/plan-form";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { ClipList, ElementClip, Exec, Lineup, Strat, Who } from "@/lib/api";
import { cn } from "@/lib/cn";
import { bytes, dateTime, mapName } from "@/lib/format";
import {
  CLIP_MAX_BYTES,
  CLIP_MAX_SECONDS,
  CLIP_SEND_ERRORS,
  cleanVideoUrl,
  clipRefusal,
  clipRejection,
  clipSrc,
  SIDES,
  SITES,
  type Side,
  type Site,
  STRAT_KINDS,
  type StratbookView,
  type StratKind,
  stratbookHref,
  TEXT_MAX,
  TITLE_MAX,
  videoHost,
} from "@/lib/stratbook";
import {
  filterExecs,
  filterStrats,
  GAME_ROLES,
  NOTES_MAX,
  PLAN_ERRORS,
  type PlanNotice,
  type PlanType,
  playerChoices,
  ROWS_MAX,
  TAG_MAX,
  TAGS_MAX,
  TIMING_MAX,
  whoValue,
} from "@/lib/stratbook-plans";

type T = Awaited<ReturnType<typeof getTranslations<"stratbook">>>;

const TAG =
  "inline-flex h-5 max-w-full items-center rounded-sm border border-border px-1.5 text-[0.6875rem] font-medium whitespace-nowrap";
/** The plans a team may write of each type (§ 2 of the contract), said when it is reached. */
const PLANS_MAX = 150;

/** A strat or an exec as the block draws it: what the two share, the rest empty. */
interface Plan {
  id: string;
  map: string;
  title: string;
  side: Side;
  /** An exec's site; a strat has none. */
  site: Site | null;
  /** A strat's kind; an exec has none. */
  kind: StratKind | null;
  timing: string;
  /** A strat's steps, or an exec's tasks. */
  rows: { who: Who; text: string; lineupId: string | null }[];
  /** An exec's steps. */
  lines: string[];
  notes: string;
  tags: string[];
  clip: ElementClip | null;
  videoUrl: string | null;
  authorName: string | null;
  updatedAt: string;
}

function ofStrat(strat: Strat): Plan {
  return {
    id: strat.id,
    map: strat.map,
    title: strat.title,
    side: strat.side,
    site: null,
    kind: strat.kind,
    timing: "",
    rows: strat.steps.map((step) => ({ who: step.who, text: step.text, lineupId: null })),
    lines: [],
    notes: strat.notes,
    tags: strat.tags,
    clip: strat.clip,
    videoUrl: strat.video_url,
    authorName: strat.author_name,
    updatedAt: strat.updated_at,
  };
}

function ofExec(exec: Exec): Plan {
  return {
    id: exec.id,
    map: exec.map,
    title: exec.title,
    side: exec.side,
    site: exec.site,
    kind: null,
    timing: exec.timing,
    rows: exec.tasks.map((task) => ({ who: task.who, text: task.text, lineupId: task.lineup_id })),
    lines: exec.steps,
    notes: exec.notes,
    tags: [],
    clip: exec.clip,
    videoUrl: exec.video_url,
    authorName: exec.author_name,
    updatedAt: exec.updated_at,
  };
}

/** A plan's side and its site or kind as small tags; the side keeps its colour and its letters. */
function Tags({ plan, t }: { plan: Plan; t: T }) {
  return (
    <>
      <span
        className={cn(
          TAG,
          plan.side === "CT" ? "border-side-ct/50 text-side-ct" : "border-side-t/50 text-side-t",
        )}
      >
        {t(`sides.${plan.side}`)}
      </span>
      {plan.site && <span className={TAG}>{t(`sites.${plan.site}`)}</span>}
      {plan.kind && <span className={TAG}>{t(`kinds.${plan.kind}`)}</span>}
    </>
  );
}

/** Who a row is for: a role in the game, a player (an icon, then the name they had), or the
 * whole team, in a dashed tag. */
function WhoTag({ who, t }: { who: Who; t: T }) {
  if (!who) {
    return (
      <span className={cn(TAG, "border-dashed text-muted-foreground")}>{t("plan.everyone")}</span>
    );
  }
  if (who.kind === "role") {
    const role = GAME_ROLES.find((r) => r === who.role);
    return <span className={cn(TAG, "bg-muted")}>{role ? t(`roles.${role}`) : who.role}</span>;
  }
  return (
    <span className={cn(TAG, "gap-1")}>
      <User aria-hidden="true" className="size-3 shrink-0" />
      <span className="sr-only">{t("plan.player")} </span>
      <span className="truncate">{who.name}</span>
    </span>
  );
}

/** A plan in the list: its title, its tags, how many rows it has and when it goes. The whole card
 * is the link that opens it. */
function PlanCard({
  plan,
  type,
  href,
  open,
  t,
}: {
  plan: Plan;
  type: PlanType;
  href: string;
  open: boolean;
  t: T;
}) {
  return (
    <li>
      <Link
        href={href}
        aria-current={open ? "true" : undefined}
        className={cn(
          "relative flex h-full flex-col gap-1.5 rounded-md border border-border bg-card p-2.5 hover:border-muted-foreground",
          "aria-[current=true]:border-highlight aria-[current=true]:bg-highlight-soft",
          // The open plan also has a bar on its left edge: a shape, not only a colour.
          "aria-[current=true]:before:absolute aria-[current=true]:before:inset-y-2 aria-[current=true]:before:left-0 aria-[current=true]:before:w-[3px] aria-[current=true]:before:rounded-full aria-[current=true]:before:bg-highlight forced-colors:aria-[current=true]:before:bg-[CanvasText]",
        )}
      >
        <span className="text-sm leading-snug font-medium break-words">{plan.title}</span>
        <span className="flex flex-wrap items-center gap-1">
          <Tags plan={plan} t={t} />
        </span>
        <span className="text-xs break-words text-muted-foreground">
          {t(`plans.${type}.rows`, { count: plan.rows.length })}
          {plan.timing && ` · ${plan.timing}`}
          {plan.tags.length > 0 && ` · ${plan.tags.join(", ")}`}
          {plan.clip?.status === "ready" && ` · ${t("lineups.hasClip")}`}
          {open && <span className="sr-only"> · {t(`plans.${type}.open`)}</span>}
        </span>
      </Link>
    </li>
  );
}

/**
 * A strat or an exec, open: its clip in the browser's player, its rows in order (who each is for,
 * what they do, and for an exec's task the lineup thrown, as a link that opens it), an exec's
 * steps, the notes, the tags, the external video as a link in a new tab (never embedded) and who
 * wrote it. A member who edits the stratbook also gets its controls: edit, delete, and the clip to
 * send, replace or remove.
 */
async function PlanDetail({
  plan,
  type,
  slug,
  view,
  href,
  lineups,
  canEdit,
  clips,
  t,
}: {
  plan: Plan;
  type: PlanType;
  slug: string;
  view: StratbookView;
  /** The page's address with this block's part of the view changed. */
  href: (change: Partial<StratbookView>) => string;
  lineups: Lineup[];
  canEdit: boolean;
  clips: ClipList | null;
  t: T;
}) {
  const [locale, timeZone] = await Promise.all([getLocale() as Promise<Locale>, getTimeZone()]);
  const clip = plan.clip;
  const video = clip?.status === "ready" ? clipSrc(slug, clip.id) : null;
  const poster = clip?.status === "ready" && clip.has_thumbnail ? clip.id : null;
  // Read again here, whatever the API kept: the address goes to a link.
  const videoUrl = plan.videoUrl ? cleanVideoUrl(plan.videoUrl) : null;
  const host = videoUrl ? videoHost(videoUrl) : null;
  const ids = { type, slug, map: plan.map, id: plan.id };
  const maxBytes = clips?.max_clip_bytes ?? CLIP_MAX_BYTES;
  const maxSeconds = clips?.max_seconds ?? CLIP_MAX_SECONDS;
  const max = bytes(maxBytes, locale);
  const closed = clipRefusal(clips);
  const clipErrors = Object.fromEntries(
    CLIP_SEND_ERRORS.map((key) => [key, t(`clip.errors.${key}`, { max, seconds: maxSeconds })]),
  ) as Record<(typeof CLIP_SEND_ERRORS)[number], string>;
  const HEAD = "text-xs font-medium text-muted-foreground";
  return (
    <div id={type} className="scroll-mt-4">
      <Panel
        title={<span className="break-words">{plan.title}</span>}
        aside={
          <Link
            href={`${href({ [type]: null })}#${type}s`}
            aria-label={t(`plans.${type}.close`)}
            title={t(`plans.${type}.close`)}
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
            label={t(`plans.${type}.clipPlayer`, { title: plan.title })}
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
        {clip?.status === "rejected" && canEdit && (
          <p className="rounded-md border border-border border-l-[3px] border-l-loss bg-background px-3 py-2 text-sm">
            <strong className="font-semibold">{t("clip.rejectedTitle")}.</strong>{" "}
            {t(
              `clip.rejected.${clipRejection(clips?.items.find((i) => i.id === clip.id)?.reason)}`,
            )}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <Tags plan={plan} t={t} />
          {plan.timing && (
            <span className="text-[0.8125rem] break-words text-muted-foreground">
              {t("plan.timingAt", { timing: plan.timing })}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <h3 className={HEAD}>{t(`rows.${type === "strat" ? "step" : "task"}.legend`)}</h3>
          {plan.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t(`plans.${type}.noRows`)}</p>
          ) : (
            <ol className="flex flex-col divide-y divide-line-soft rounded-md border border-line-soft">
              {plan.rows.map((row, index) => {
                const lineup = row.lineupId ? lineups.find((l) => l.id === row.lineupId) : null;
                return (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and the list is drawn once
                    key={index}
                    className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-x-2 gap-y-1 px-2.5 py-2 sm:grid-cols-[1.25rem_8.5rem_minmax(0,1fr)]"
                  >
                    <span
                      aria-hidden="true"
                      className="text-xs leading-5 font-medium text-muted-foreground tabular-nums"
                    >
                      {index + 1}
                    </span>
                    <span className="flex min-w-0">
                      <WhoTag who={row.who} t={t} />
                    </span>
                    <span className="flex min-w-0 flex-col gap-1 max-sm:col-start-2">
                      <span className="text-sm break-words">{row.text}</span>
                      {lineup && (
                        <Link
                          href={`${stratbookHref(slug, { ...view, lineup: lineup.id, form: null })}#lineup`}
                          className="inline-flex max-w-full items-center gap-1.5 self-start text-[0.8125rem] text-link underline underline-offset-3"
                        >
                          <Crosshair aria-hidden="true" className="size-3.5 shrink-0" />
                          <span className="break-words">
                            {t("plan.lineup", {
                              grenade: t(`grenades.${lineup.grenade}`),
                              title: lineup.title,
                            })}
                          </span>
                        </Link>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {plan.lines.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <h3 className={HEAD}>{t("rows.step.legend")}</h3>
            <ol className="flex list-decimal flex-col gap-1 pl-6 text-sm marker:text-xs marker:font-medium marker:text-muted-foreground">
              {plan.lines.map((line, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: steps have no id and the list is drawn once
                <li key={index} className="break-words">
                  {line}
                </li>
              ))}
            </ol>
          </div>
        )}

        {plan.notes && (
          <div className="flex flex-col gap-1">
            <h3 className={HEAD}>{t("plan.notes")}</h3>
            <p className="max-w-prose text-sm break-words whitespace-pre-line">{plan.notes}</p>
          </div>
        )}

        {plan.tags.length > 0 && (
          <div className="flex flex-col gap-1">
            <h3 className={HEAD}>{t("plan.tags")}</h3>
            <ul className="flex flex-wrap gap-1">
              {plan.tags.map((tag) => (
                <li key={tag} className={cn(TAG, "font-normal")}>
                  <span className="truncate">{tag}</span>
                </li>
              ))}
            </ul>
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
          {t("detail.by", { name: plan.authorName ?? t("detail.formerMember") })}
          {" · "}
          {t(`plans.${type}.updated`, { date: dateTime(plan.updatedAt, locale, timeZone) })}
        </p>

        {canEdit && (
          <div className="flex flex-col gap-3 border-t border-line-soft pt-3.5">
            <div className="flex flex-col gap-2">
              <h3 className={HEAD}>{t("clip.title")}</h3>
              {!clip && (
                <p className="text-sm text-muted-foreground">{t(`plans.${type}.noClip`)}</p>
              )}
              <ClipUpload
                key={plan.id}
                slug={slug}
                map={plan.map}
                lineupId={plan.id}
                attach={attachPlanClip.bind(null, type, slug, plan.map, plan.id)}
                title={plan.title}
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
                  attaching: t(`plans.${type}.clipAttaching`),
                  sent: t("clip.sent"),
                  aborted: t("clip.aborted"),
                  errors: clipErrors,
                  lineupErrors: planErrors(t, type),
                }}
              />
              {clip && (
                <form action={removePlanClip}>
                  <HiddenFields values={ids} />
                  <ConfirmSubmit
                    size="sm"
                    label={t("clip.remove")}
                    question={t(`plans.${type}.clipRemoveQuestion`)}
                    confirm={t("clip.removeYes")}
                    cancel={t("detail.cancel")}
                  />
                </form>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-line-soft pt-3.5">
              <Link
                href={`${href({ [type]: plan.id, [`${type}Form`]: "edit" })}#${type}`}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                {t("detail.edit")}
              </Link>
              <form action={removePlan}>
                <HiddenFields values={ids} />
                <ConfirmSubmit
                  size="sm"
                  label={t("detail.delete")}
                  question={t(`plans.${type}.deleteQuestion`)}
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

/** Every refusal a plan can meet, worded for its type with the contract's limits. */
function planErrors(t: T, type: PlanType) {
  const limits = {
    type,
    max: PLANS_MAX,
    rows: ROWS_MAX,
    text: TEXT_MAX,
    notes: NOTES_MAX,
    timing: TIMING_MAX,
    tags: TAGS_MAX,
    tag: TAG_MAX,
    title: TITLE_MAX,
  };
  return Object.fromEntries(
    PLAN_ERRORS.map((key) => [key, t(`planErrors.${key}`, limits)]),
  ) as Record<(typeof PLAN_ERRORS)[number], string>;
}

function rowLabels(t: T, of: "step" | "task"): RowLabels {
  const raw = (key: string) => t.raw(`rows.${of}.${key}`) as string;
  return {
    legend: t(`rows.${of}.legend`),
    hint: t(`rows.${of}.hint`, { max: ROWS_MAX, length: TEXT_MAX }),
    add: t(`rows.${of}.add`),
    full: t(`rows.${of}.full`, { max: ROWS_MAX }),
    text: raw("text"),
    who: raw("who"),
    lineup: raw("lineup"),
    up: raw("up"),
    down: raw("down"),
    remove: raw("remove"),
    moved: raw("moved"),
    removed: raw("removed"),
  };
}

/** The plan's form in its panel: a new one on the page's map, or the open one's. */
function FormPanel({
  type,
  slug,
  view,
  plan,
  cancelHref,
  roster,
  lineups,
  t,
}: {
  type: PlanType;
  slug: string;
  view: StratbookView;
  plan: Plan | null;
  cancelHref: string;
  roster: { user_id: string; name: string }[];
  lineups: Lineup[];
  t: T;
}) {
  const initial: PlanInitial = plan
    ? {
        side: plan.side,
        site: plan.site ?? "A",
        kind: plan.kind ?? "default",
        title: plan.title,
        timing: plan.timing,
        notes: plan.notes,
        tags: plan.tags.join(", "),
        video_url: plan.videoUrl ?? "",
        rows: plan.rows.map((row) => ({
          who: whoValue(row.who),
          text: row.text,
          // A lineup the page does not list cannot be chosen again: the task goes without.
          lineup: lineups.some((l) => l.id === row.lineupId) ? (row.lineupId ?? "") : "",
        })),
        steps: plan.lines,
      }
    : {
        // A new plan starts from the filters in place: it shows in the list once written.
        side: (type === "strat" ? view.stratSide : view.execSide) ?? "T",
        site: view.execSite ?? "A",
        kind: view.kind ?? "default",
        title: "",
        timing: "",
        notes: "",
        tags: "",
        video_url: "",
        rows: [],
        steps: [],
      };
  const word = t as unknown as (key: string) => string;
  const pick = <K extends string>(group: string, keys: readonly K[]) =>
    Object.fromEntries(keys.map((key) => [key, word(`${group}.${key}`)])) as Record<K, string>;
  return (
    <div id={type} className="scroll-mt-4">
      <Panel
        title={plan ? t(`plans.${type}.edit`) : t(`plans.${type}.new`)}
        aside={t("form.map", { map: mapName(view.map) })}
      >
        <PlanForm
          key={plan?.id ?? "new"}
          type={type}
          slug={slug}
          map={view.map}
          planId={plan?.id}
          initial={initial}
          players={playerChoices(roster, plan?.rows.map((row) => row.who) ?? [])}
          lineups={lineups.map((l) => ({
            id: l.id,
            label: t("plan.lineup", { grenade: t(`grenades.${l.grenade}`), title: l.title }),
          }))}
          cancelHref={cancelHref}
          labels={{
            title: t("form.title"),
            titleHint: t(`plans.${type}.titleHint`, { max: TITLE_MAX }),
            side: t("plan.side"),
            site: t("plan.site"),
            kind: t("plan.kind"),
            timing: t("plan.timing"),
            timingHint: t("plan.timingHint", { max: TIMING_MAX }),
            notes: t("plan.notes"),
            notesHint: t("plan.notesHint", { max: NOTES_MAX }),
            tags: t("plan.tags"),
            tagsHint: t("plan.tagsHint", { count: TAGS_MAX, length: TAG_MAX }),
            videoUrl: t("form.videoUrl"),
            videoUrlHint: t("form.videoUrlHint"),
            clipHint: plan ? null : t(`plans.${type}.clipHint`),
            submit: plan ? t("form.save") : t(`plans.${type}.create`),
            cancel: t("form.cancel"),
            everyone: t("plan.everyone"),
            rolesGroup: t("plan.rolesGroup"),
            playersGroup: t("plan.playersGroup"),
            former: t.raw("plan.former") as string,
            noLineup: t("plan.noLineup"),
            sides: pick("sides", SIDES),
            sites: pick("sites", SITES),
            kinds: pick("kinds", STRAT_KINDS),
            roles: pick("roles", GAME_ROLES),
            rows: rowLabels(t, type === "strat" ? "step" : "task"),
            steps: rowLabels(t, "step"),
            errors: planErrors(t, type),
          }}
        />
      </Panel>
    </div>
  );
}

/**
 * The strats or the execs of a map, one block of the stratbook's page, built as the lineups' one:
 * filters (links, kept in the address), the plans as cards, and beside them the one that is open,
 * or its form. Nothing is open: the cards take the whole width. On a phone the open plan comes
 * under the list, and its link scrolls to it. What a write did is said at the top of the block.
 */
export async function PlanBlock({
  slug,
  view,
  lineups,
  roster,
  canEdit,
  clips,
  notice,
  ...given
}: {
  slug: string;
  view: StratbookView;
  /** The map's lineups, which an exec's task can name. */
  lineups: Lineup[];
  /** The players a row can be given to. */
  roster: { user_id: string; name: string }[];
  canEdit: boolean;
  clips: ClipList | null;
  /** What a write of this block's type just did, from the address. */
  notice: PlanNotice | null;
} & ({ type: "strat"; plans: Strat[] } | { type: "exec"; plans: Exec[] })) {
  const t = await getTranslations("stratbook");
  const { type } = given;
  // Every plan of the map, latest first, then those the filters keep.
  const all = given.type === "strat" ? given.plans.map(ofStrat) : given.plans.map(ofExec);
  const kept =
    given.type === "strat"
      ? filterStrats(given.plans, view).map((p) => p.id)
      : filterExecs(given.plans, view).map((p) => p.id);
  const shown = all.filter((plan) => kept.includes(plan.id));
  const openId = type === "strat" ? view.strat : view.exec;
  const open = openId ? (all.find((plan) => plan.id === openId) ?? null) : null;
  const form = canEdit ? (type === "strat" ? view.stratForm : view.execForm) : null;
  const beside = form === "new" || open !== null;
  const sideKey = type === "strat" ? "stratSide" : "execSide";
  const second = type === "strat" ? "kind" : "execSite";
  const filtered = view[sideKey] !== null || view[second] !== null;
  const map = mapName(view.map);
  // The other blocks keep their place; a form opened here closes theirs (one form at a time).
  const href = (change: Partial<StratbookView>) =>
    stratbookHref(slug, {
      ...view,
      ...(change.stratForm || change.execForm
        ? { form: null, stratForm: null, execForm: null }
        : {}),
      [`${type}Form`]: null,
      ...change,
    });
  // A filter closes the open plan: it may no longer be in the list.
  const filter = (change: Partial<StratbookView>) => href({ [type]: null, ...change });
  const clear = filter({ [sideKey]: null, [second]: null });
  const word = t as unknown as (key: string) => string;
  const choices = <K extends string>(
    key: "stratSide" | "execSide" | "kind" | "execSite",
    group: string,
    values: readonly K[],
  ) => [
    {
      key: "all",
      label: t("plan.all"),
      href: filter({ [key]: null }),
      current: view[key] === null,
    },
    ...values.map((value) => ({
      key: value,
      label: word(`${group}.${value}`),
      href: filter({ [key]: value }),
      current: view[key] === value,
    })),
  ];
  return (
    <section
      id={`${type}s`}
      aria-label={t(`plans.${type}.title`)}
      className={cn(
        "grid scroll-mt-4 items-start gap-4",
        beside && "lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]",
      )}
    >
      <Panel
        title={t(`plans.${type}.title`)}
        aside={
          <>
            {all.length > 0 && (
              <span className="tabular-nums">
                {t("lineups.count", { shown: shown.length, total: all.length })}
              </span>
            )}
            {canEdit && (
              <Link
                href={`${href({ [type]: null, [`${type}Form`]: "new" })}#${type}`}
                className={buttonVariants({ size: "sm" })}
              >
                <Plus aria-hidden="true" />
                {t(`plans.${type}.add`)}
              </Link>
            )}
          </>
        }
        flush
      >
        {notice && (
          <p
            role={"error" in notice ? "alert" : "status"}
            className={cn(
              "flex items-start gap-2 border-b border-line-soft px-3.5 py-2.5 text-sm",
              "error" in notice && "text-destructive",
            )}
          >
            {"error" in notice ? (
              <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-win" />
            )}
            {"error" in notice
              ? planErrors(t, type)[notice.error]
              : t(`planDone.${notice.done}`, { type })}
          </p>
        )}
        {all.length > 0 && (
          <nav
            aria-label={t(`plans.${type}.filters`)}
            className="flex flex-col gap-2 border-b border-line-soft px-3.5 py-3"
          >
            <FilterLinks label={t("plan.side")} choices={choices(sideKey, "sides", SIDES)} />
            {type === "strat" ? (
              <FilterLinks label={t("plan.kind")} choices={choices("kind", "kinds", STRAT_KINDS)} />
            ) : (
              <FilterLinks label={t("plan.site")} choices={choices("execSite", "sites", SITES)} />
            )}
          </nav>
        )}
        {openId && !open && (
          <p role="status" className="border-b border-line-soft px-3.5 py-2.5 text-sm">
            {t(`plans.${type}.gone`)}
          </p>
        )}
        {shown.length === 0 ? (
          <p className="max-w-prose px-3.5 py-4 text-sm text-muted-foreground">
            {all.length === 0 ? (
              t(`plans.${type}.${canEdit ? "emptyEdit" : "emptyRead"}`, { map })
            ) : (
              <>
                {t(`plans.${type}.emptyFilters`, { map })}{" "}
                <Link href={clear} className="text-link underline underline-offset-3">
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
            {shown.map((plan) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                type={type}
                href={`${href({ [type]: plan.id })}#${type}`}
                open={open?.id === plan.id}
                t={t}
              />
            ))}
          </ul>
        )}
        {filtered && shown.length > 0 && shown.length < all.length && (
          <p className="border-t border-line-soft px-3.5 py-2.5 text-[0.8125rem]">
            <Link href={clear} className="text-link underline underline-offset-3">
              {t("lineups.clearFilters")}
            </Link>
          </p>
        )}
      </Panel>
      {form === "new" ? (
        <FormPanel
          type={type}
          slug={slug}
          view={view}
          plan={null}
          cancelHref={`${href({})}#${type}s`}
          roster={roster}
          lineups={lineups}
          t={t}
        />
      ) : open && form === "edit" ? (
        <FormPanel
          type={type}
          slug={slug}
          view={view}
          plan={open}
          cancelHref={`${href({})}#${type}`}
          roster={roster}
          lineups={lineups}
          t={t}
        />
      ) : open ? (
        <PlanDetail
          plan={open}
          type={type}
          slug={slug}
          view={view}
          href={href}
          lineups={lineups}
          canEdit={canEdit}
          clips={clips}
          t={t}
        />
      ) : null}
    </section>
  );
}
