// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { TriangleAlert } from "lucide-react";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { setDiscordMessages, unlinkDiscord } from "@/app/actions";
import { KeptHeading } from "@/components/notifications/kept-heading";
import { LinkOutcome } from "@/components/notifications/link-outcome";
import { PushSetting } from "@/components/notifications/push-setting";
import { SendTest, type TestLabels } from "@/components/notifications/send-test";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { safeLink } from "@/lib/extension";
import { shortDay } from "@/lib/format";
import type { TestChannel } from "@/lib/notification-test";
import { discordLinkHref, discordOutcome, type Notifications } from "@/lib/notifications";

/**
 * How the session report comes to the player: the app's notification, with the devices that
 * receive it, and the Discord bot's direct message, with the linked account. Both off until the
 * player turns them on. A channel the instance has no keys for is left out, the whole panel
 * without any. `outcome` is how linking Discord went (`?discord=`).
 */
export async function NotificationsPanel({
  notifications,
  outcome,
  failed,
}: {
  notifications: Notifications;
  outcome: string | undefined;
  /** The last change of the Discord messages was not saved. */
  failed: boolean;
}) {
  const { push, discord } = notifications;
  const publicKey = push.available ? push.public_key : null;
  if (!publicKey && !discord.available) return null;
  const [t, locale, timeZone] = await Promise.all([
    getTranslations("notifications"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const linked = discordOutcome(outcome, discord.linked);
  // One yellow action at most, and none once a channel is on.
  const quiet = push.enabled || discord.enabled;
  return (
    <section id="notifications" aria-label={t("title")} className="scroll-mt-16">
      <Panel title={t("title")} flush>
        <div className="flex flex-col gap-2.5 px-3.5 py-3">
          <p className="max-w-prose text-[0.8125rem] text-muted-foreground">{t("lead")}</p>
          {linked && (
            <LinkOutcome good={linked === "linked"} text={t(`discord.outcome.${linked}`)} />
          )}
        </div>
        {publicKey && (
          <PushSetting
            publicKey={publicKey}
            enabled={push.enabled}
            primary={!quiet}
            locale={locale}
            devices={push.devices.map((device) => {
              const name = device.label || t("push.device");
              return {
                id: device.id,
                name,
                detail: [
                  t("push.added", { date: shortDay(device.created_at, locale, timeZone) }),
                  device.last_ok_at &&
                    t("push.lastSent", { date: shortDay(device.last_ok_at, locale, timeZone) }),
                ]
                  .filter(Boolean)
                  .join(" · "),
                removeLabel: t("push.removeFor", { device: name }),
              };
            })}
            labels={{
              title: t("push.title"),
              off: t("push.off"),
              on: t("push.on"),
              onHere: t("push.onHere"),
              elsewhere: t("push.elsewhere"),
              nowhere: t("push.nowhere"),
              enable: t("push.enable"),
              enableFor: t("push.enableFor"),
              working: t("push.working"),
              add: t("push.add"),
              disable: t("push.disable"),
              disableFor: t("push.disableFor"),
              disableAll: t("push.disableAll"),
              install: t("push.install"),
              insecure: t("push.insecure"),
              unsupported: t("push.unsupported"),
              ios: t("push.ios"),
              blocked: t("push.blocked"),
              dismissed: t("push.dismissed"),
              failed: t("push.failed"),
              saveFailed: t("push.saveFailed"),
              offline: t("push.offline"),
              devices: t("push.devices"),
              here: t("push.here"),
              remove: t("push.remove"),
              test: await testLabels("push"),
              testElsewhere: t("test.push.sentElsewhere"),
            }}
          />
        )}
        {discord.available && (
          <DiscordSetting
            discord={discord}
            primary={!quiet && !publicKey}
            failed={failed}
            locale={locale}
            timeZone={timeZone}
          />
        )}
      </Panel>
    </section>
  );
}

async function testLabels(channel: TestChannel): Promise<TestLabels> {
  const t = await getTranslations("notifications.test");
  return {
    send: t(`${channel}.send`),
    sending: t("sending"),
    results: {
      sent: t(`${channel}.sent`),
      no_device: t("no_device"),
      unreachable: t("unreachable"),
      unavailable: t("unavailable"),
      failed: t("failed"),
      expired: t("expired"),
      waiting: t("waiting"),
      limited: t("limited"),
      off: t("off"),
      offline: t("offline"),
    },
  };
}

/** The direct messages of the instance's Discord bot: linking the account turns them on. */
async function DiscordSetting({
  discord,
  primary,
  failed,
  locale,
  timeZone,
}: {
  discord: Notifications["discord"];
  primary: boolean;
  failed: boolean;
  locale: Locale;
  timeZone: string;
}) {
  const t = await getTranslations("notifications.discord");
  const server = safeLink(discord.server_url);
  const status =
    discord.linked && discord.linked_at
      ? t(!discord.enabled ? "off" : discord.unreachable ? "onUnreachable" : "on", {
          date: shortDay(discord.linked_at, locale, timeZone),
        })
      : t("hint");
  const join = server && (
    <a
      href={server}
      target="_blank"
      rel="noopener noreferrer"
      className="text-link underline decoration-1 underline-offset-3 hover:decoration-2"
    >
      {t("join")}
    </a>
  );
  return (
    <div className="flex flex-col gap-2.5 border-t border-line-soft px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="min-w-0">
          <KeptHeading state={discord.linked} describedBy="discord-state">
            {t("title")}
          </KeptHeading>
          <p id="discord-state" className="max-w-prose text-[0.8125rem] text-muted-foreground">
            {status}
          </p>
        </div>
        {discord.linked ? (
          <div className="flex flex-wrap items-center gap-2">
            <form action={unlinkDiscord}>
              <Button type="submit" variant="ghost" aria-label={t("unlinkFor")}>
                {t("unlink")}
              </Button>
            </form>
            <form action={setDiscordMessages}>
              <Button
                type="submit"
                name="discord"
                value={discord.enabled ? "off" : "on"}
                variant="outline"
                aria-label={t(discord.enabled ? "disableFor" : "enableFor")}
              >
                {t(discord.enabled ? "disable" : "enable")}
              </Button>
            </form>
          </div>
        ) : (
          // A plain link: it leaves the site for Discord, which sends the player back here.
          <a
            href={discordLinkHref(locale)}
            className={cn(buttonVariants({ variant: primary ? "default" : "outline" }))}
          >
            {t("link")}
          </a>
        )}
      </div>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t("failed")}
        </p>
      )}
      {discord.enabled && discord.unreachable ? (
        <div className="flex max-w-prose items-start gap-2 rounded-lg border border-destructive/40 px-3.5 py-2.5 text-sm">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
          <p>
            {t(server ? "unreachable" : "unreachableShared")} {join}
          </p>
        </div>
      ) : (
        discord.enabled && (
          <p className="max-w-prose text-[0.8125rem] text-muted-foreground">
            {t(server ? "server" : "shared")} {join}
          </p>
        )
      )}
      {discord.enabled && <SendTest channel="discord" labels={await testLabels("discord")} />}
    </div>
  );
}
