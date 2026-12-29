// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { getTranslations } from "next-intl/server";
import type { Locale, Tone } from "@/i18n/locale";
import type { Advice } from "@/lib/api";
import { mapName, metric, placeName } from "@/lib/format";
import { headline } from "@/lib/headline";
import { bound } from "@/lib/punctuation";

/** How a finding's figure is written: a pattern's is a plain value. */
const basisOf = ({ basis }: Advice["args"]) => (basis === "pattern" ? "value" : basis);

/** A finding's sentence in the chosen tone, the same on the home page and in the report. */
export function findingText(
  t: Awaited<ReturnType<typeof getTranslations<"advice">>>,
  item: Advice,
  tone: Tone,
  locale: Locale,
): string {
  const { args } = item;
  const basis = basisOf(args);
  return t(`rules.${item.rule_id}.${tone}`, {
    events: args.events,
    session: metric(args.session, args.unit, basis, locale),
    reference: metric(args.reference, args.unit, basis, locale),
    zone: placeName(args.zone, (site) => t("bombsite", { site })),
    map: mapName(args.map ?? null),
    side: args.side ?? "",
    history: args.history_events ?? 0,
  });
}

/**
 * The figure a finding rests on, as the analyst's sentence gives it: "0.21 per round, against ", then
 * the reference's own figure, for the caller to say whose it is. The same in both tones: without it,
 * a coach's sentence says that something is too much and never what enough is. `null` for a pattern,
 * which is compared with nothing.
 */
export function comparedText(
  t: Awaited<ReturnType<typeof getTranslations<"advice">>>,
  item: Advice,
  locale: Locale,
): { before: string; usual: string } | null {
  const { args } = item;
  if (args.basis === "pattern" || args.reference === null) return null;
  const usual = bound(metric(args.reference, args.unit, basisOf(args), locale));
  const figures = headline(findingText(t, item, "analyst", locale)).rest;
  const at = figures?.lastIndexOf(usual) ?? -1;
  return figures && at > 0 ? { before: figures.slice(0, at), usual } : null;
}
