// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { TriangleAlert } from "lucide-react";
import { DiscordControls } from "@/components/teams/discord-controls";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { dateTime, day } from "@/lib/format";
import {
  DISCORD_DONE,
  DISCORD_ERRORS,
  isDiscordLocale,
  lastError,
  needsRelink,
  type TeamDiscord,
} from "@/lib/team-discord";

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * The team's Discord channel, where its match reports are posted: whether one is linked, since
 * when, the last message and why the last one failed, for every member who reads the team's
 * matches; and its controls for one who manages it (`can_manage`, never in the read-only demo).
 * On an instance without a secret key, the panel only says the feature is closed.
 */
export function DiscordPanel({
  slug,
  discord,
  demo,
  locale,
  timeZone,
  t,
}: {
  slug: string;
  discord: TeamDiscord;
  demo: boolean;
  locale: Locale;
  timeZone: string;
  /** The translator of `teams`. */
  t: T;
}) {
  const { link } = discord;
  const manages = discord.available && discord.can_manage && !demo;
  const failure = lastError(link?.last_error ?? null);
  const broken = needsRelink(failure);
  const status = link ? (broken ? "broken" : "linked") : "unlinked";
  const pick = (group: string, keys: readonly string[]) =>
    Object.fromEntries(keys.map((key) => [key, t(`discord.${group}.${key}`)]));
  return (
    <Panel
      title={t("discord.title")}
      aside={discord.available ? <span>{t(`discord.${status}`)}</span> : null}
      bodyClassName="flex flex-col gap-4"
    >
      {!discord.available ? (
        <p className="max-w-prose text-sm text-muted-foreground">{t("discord.unavailable")}</p>
      ) : (
        <>
          <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{t("discord.lead")}</p>
          {link && (
            <p className="text-sm">
              {t("discord.since", { date: day(link.linked_at.slice(0, 10), locale) })}
              <span className="text-muted-foreground">
                {" · "}
                {link.last_posted_at
                  ? t("discord.lastPosted", {
                      date: dateTime(link.last_posted_at, locale, timeZone),
                    })
                  : t("discord.neverPosted")}
                {!manages &&
                  ` · ${t(`discord.summary.${link.mode}`)} ${t(`discord.language.${link.locale}`)}`}
              </span>
            </p>
          )}
          {link && failure && (
            <p className="flex items-start gap-2 rounded-lg border border-destructive/40 px-3.5 py-2.5 text-sm text-destructive">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>
                {t(`discord.lastError.${failure}`)}
                {broken && ` ${t(manages ? "discord.relink" : "discord.relinkReader")}`}
              </span>
            </p>
          )}
          {!link && !manages && (
            <p className="max-w-prose text-sm text-muted-foreground">{t("discord.none")}</p>
          )}
        </>
      )}
      {manages && (
        <DiscordControls
          slug={slug}
          link={link ? { mode: link.mode, locale: link.locale } : null}
          broken={broken}
          defaultLocale={isDiscordLocale(locale) ? locale : "en"}
          labels={{
            help: t("discord.help"),
            secret: t("discord.secret"),
            webhook: t("discord.webhook"),
            webhookHint: t("discord.webhookHint"),
            mode: t("discord.mode"),
            modes: {
              match: { label: t("discord.modes.match.label"), hint: t("discord.modes.match.hint") },
              evening: {
                label: t("discord.modes.evening.label"),
                hint: t("discord.modes.evening.hint"),
              },
            },
            locale: t("discord.locale"),
            locales: { fr: t("discord.locales.fr"), en: t("discord.locales.en") },
            link: t("discord.link"),
            save: t("discord.save"),
            test: t("discord.test"),
            replace: t("discord.replace"),
            replaceLead: t("discord.replaceLead"),
            replaceButton: t("discord.replaceButton"),
            remove: t("discord.remove"),
            removeFor: t("discord.removeFor"),
            removeConfirm: t("discord.removeConfirm"),
            removeYes: t("discord.removeYes"),
            cancel: t("cancel"),
            done: pick("done", DISCORD_DONE),
            errors: pick("errors", DISCORD_ERRORS),
          }}
        />
      )}
    </Panel>
  );
}
