// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import type { UploadLabels } from "@/components/upload/upload-form";
import type { PluralLabel } from "@/lib/format";
import type { SendError } from "@/lib/upload";

/** The errors a send can meet, the player's own or for a team. */
const SEND_ERRORS = [
  "not_a_demo",
  "too_large",
  "consent",
  "quota",
  "busy",
  "disk_full",
  "off",
  "date",
  "network",
  "signed_out",
  "unread",
  "unknown",
] as const satisfies readonly SendError[];
/** Those said otherwise for a team, or that only a team's demo meets: its limits, its roster, the
 * member's role. */
const TEAM_ERRORS = [
  "quota",
  "busy",
  "forbidden",
  "not_enough_roster",
  "roster_not_agreed",
  "team_consent_required",
  "team_not_found",
] as const satisfies readonly SendError[];

/** The texts of the send form, on the player's page or a team's; `max` is the largest file. */
export async function uploadLabels(max: string, team: boolean): Promise<UploadLabels> {
  const [t, q, own] = await Promise.all([
    getTranslations("upload"),
    getTranslations("uploadQueue"),
    getTranslations("teamUpload"),
  ]);
  const plural = (key: string) => q.raw(key) as PluralLabel;
  return {
    dropTitle: t("dropTitle"),
    dropHint: t("dropHint", { max }),
    choose: t("choose"),
    add: q("add"),
    remove: t("remove"),
    mode: t("mode"),
    modes: { faceit: t("modes.faceit"), esea: t("modes.esea"), scrim: t("modes.scrim") },
    date: t("date"),
    dateHint: team ? own("dateHint") : t("dateHint"),
    dateFaceit: team ? own("dateFaceit") : t("dateFaceit"),
    dateFrom: { file: q("dateFrom.file"), faceit: q("dateFrom.faceit") },
    send: t("send"),
    sendMany: plural("sendMany"),
    stop: q("stop"),
    left: plural(team ? "leftTeam" : "left"),
    over: q.raw("over") as string,
    progress: t.raw("progress") as string,
    states: {
      ready: q("states.ready"),
      waiting: q("states.waiting"),
      held: q("states.held"),
      sending: q("states.sending"),
      received: q("states.received"),
      refused: q("states.refused"),
    },
    held: q("held"),
    done: team ? own("done") : t("done"),
    received: plural("received"),
    refused: plural("refused"),
    unsent: plural("unsent"),
    follow: team ? own("follow") : q("follow"),
    again: q("again"),
    leave: q("leave"),
    errors: {
      ...Object.fromEntries(
        SEND_ERRORS.map((key) => [
          key,
          key === "too_large" ? t("errors.too_large", { max }) : t(`errors.${key}`),
        ]),
      ),
      ...(team && Object.fromEntries(TEAM_ERRORS.map((key) => [key, own(`errors.${key}`)]))),
      unknown: t("errors.unknown"),
    },
  };
}
