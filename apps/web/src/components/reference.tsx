// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/locale";
import type { SessionReport } from "@/lib/api";
import { day, number } from "@/lib/format";
import { listOf, whyOtherModes } from "@/lib/reference";

/** The modes of a session as the site names them: "FACEIT", "Premier and FACEIT". `null` when the
 * API does not give them. */
export async function sessionModes(
  modes: readonly string[] | undefined,
  locale: Locale,
): Promise<string | null> {
  if (!modes?.length) return null;
  const t = await getTranslations("match");
  return listOf(
    modes.map((mode) => (t.has(`modes.${mode}`) ? t(`modes.${mode}`) : mode)),
    locale,
  );
}

/**
 * What a session is compared to, always named: a short label and the full sentence. With
 * `modes`, the session's own, the sentence also says why matches of other modes are in it.
 */
export async function describeReference(
  reference: SessionReport["reference"],
  locale: Locale,
  modes?: readonly string[],
): Promise<{ short: string | null; sentence: string }> {
  const t = await getTranslations("sessions");
  if (reference.kind === "self") {
    const { matches, rounds } = reference;
    const span = { since: day(reference.since, locale), until: day(reference.until, locale) };
    const known = reference.modes ?? [];
    const [only] = known;
    // One mode, named as the matches' ("your 14 FACEIT matches").
    const ofMode = (mode: string) => (t.has(`ofMode.${mode}`) ? t(`ofMode.${mode}`) : mode);
    const why = whyOtherModes(reference, modes);
    const reason =
      why === "session"
        ? t("mixedSession")
        : why === "mode" && modes?.[0]
          ? t("tooFewOfMode", {
              mode: ofMode(modes[0]),
              minMatches: reference.min_matches,
              minRounds: reference.min_rounds,
            })
          : null;
    const said = (sentence: string) => (reason ? `${sentence} ${reason}` : sentence);
    if (known.length > 1) {
      const all = (await sessionModes(known, locale)) ?? "";
      return {
        short: t("refSelfMixed", { matches, modes: all }),
        sentence: said(t("referenceMixed", { matches, rounds, modes: all, ...span })),
      };
    }
    if (only) {
      const mode = ofMode(only);
      return {
        short: t("refSelfMode", { matches, mode }),
        sentence: said(t("referenceMode", { matches, rounds, mode, ...span })),
      };
    }
    return {
      short: t("refSelf", { matches }),
      sentence: t("reference", { matches, rounds, ...span }),
    };
  }
  if (reference.kind === "level") {
    const low = number(reference.level_low, locale);
    const high = number(reference.level_high, locale);
    const { matches } = reference;
    // Its own words for each: a FACEIT player is never said to be compared with Premier players.
    return reference.modes?.[0] === "faceit"
      ? {
          short: t("refLevelFaceit", { low, high }),
          sentence: t("levelReferenceFaceit", { low, high, matches }),
        }
      : {
          short: t("refLevel", { low, high }),
          sentence: t("levelReference", { low, high, matches }),
        };
  }
  return {
    short: null,
    sentence: t("notEnough", {
      minMatches: reference.min_matches,
      minRounds: reference.min_rounds,
      matches: reference.matches,
      rounds: reference.rounds,
    }),
  };
}
