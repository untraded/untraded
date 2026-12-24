// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronDown, Scale } from "lucide-react";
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
 * What a session is compared to, always named: a short label, the same shorter still for the line
 * under the report's title, and the full sentence. With `modes`, the session's own, the sentence
 * also says why matches of other modes are in it.
 */
export async function describeReference(
  reference: SessionReport["reference"],
  locale: Locale,
  modes?: readonly string[],
): Promise<{ short: string | null; line: string | null; sentence: string }> {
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
        line: t("referenceLine.selfMixed", { matches, modes: all }),
        sentence: said(t("referenceMixed", { matches, rounds, modes: all, ...span })),
      };
    }
    if (only) {
      const mode = ofMode(only);
      return {
        short: t("refSelfMode", { matches, mode }),
        line: t("referenceLine.selfMode", { matches, mode }),
        sentence: said(t("referenceMode", { matches, rounds, mode, ...span })),
      };
    }
    return {
      short: t("refSelf", { matches }),
      line: t("referenceLine.self", { matches }),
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
          line: t("referenceLine.levelFaceit", { low, high }),
          sentence: t("levelReferenceFaceit", { low, high, matches }),
        }
      : {
          short: t("refLevel", { low, high }),
          line: t("referenceLine.level", { low, high }),
          sentence: t("levelReference", { low, high, matches }),
        };
  }
  const missing = t("notEnough", {
    minMatches: reference.min_matches,
    minRounds: reference.min_rounds,
    matches: reference.matches,
    rounds: reference.rounds,
  });
  return {
    short: null,
    line: null,
    sentence: reference.level_pending ? `${t("levelPending")} ${missing}` : missing,
  };
}

/**
 * What the session is compared to, on one line (cut short on a narrow phone rather than wrapped);
 * a click unfolds the whole sentence: the dates, the rounds, why other modes are in it.
 */
export async function ReferenceLine({
  named,
}: {
  named: Awaited<ReturnType<typeof describeReference>>;
}) {
  const t = await getTranslations("sessions");
  return (
    <details className="group/ref text-sm text-muted-foreground">
      <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-2 hover:text-foreground [&::-webkit-details-marker]:hidden">
        <Scale aria-hidden="true" className="size-4 shrink-0" />
        <span className="truncate">
          {named.line ? (
            <>
              {t("referenceLine.label")}{" "}
              <span className="font-semibold text-foreground">{named.line}</span>
            </>
          ) : (
            <span className="font-semibold text-foreground">{t("noReferenceTitle")}</span>
          )}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-open/ref:rotate-180"
        />
      </summary>
      <p className="mt-1 max-w-[78ch] pl-6">{named.sentence}</p>
    </details>
  );
}
