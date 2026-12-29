// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronDown, Scale } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/locale";
import type { SessionReport } from "@/lib/api";
import { cn } from "@/lib/cn";
import { day, number } from "@/lib/format";
import { HIT } from "@/lib/hit";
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
 * also says why matches of other modes are in it, and `other` says it in a few words, to show
 * without being asked: a gap against another mode does not mean the same.
 */
export async function describeReference(
  reference: SessionReport["reference"],
  locale: Locale,
  modes?: readonly string[],
): Promise<{
  short: string | null;
  line: string | null;
  sentence: string;
  other: string | null;
}> {
  const t = await getTranslations("sessions");
  // One mode, named as the matches' ("your 14 FACEIT matches").
  const ofMode = (mode: string) => (t.has(`ofMode.${mode}`) ? t(`ofMode.${mode}`) : mode);
  const why = whyOtherModes(reference, modes);
  if (reference.kind === "self") {
    const { matches, rounds } = reference;
    const span = { since: day(reference.since, locale), until: day(reference.until, locale) };
    const known = reference.modes ?? [];
    const [only] = known;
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
    const other = why === "mode" && modes?.[0] ? t("otherModes", { mode: ofMode(modes[0]) }) : null;
    const said = (sentence: string) => (reason ? `${sentence} ${reason}` : sentence);
    if (known.length > 1) {
      const all = (await sessionModes(known, locale)) ?? "";
      return {
        short: t("refSelfMixed", { matches, modes: all }),
        line: t("referenceLine.selfMixed", { matches, modes: all }),
        sentence: said(t("referenceMixed", { matches, rounds, modes: all, ...span })),
        other,
      };
    }
    if (only) {
      const mode = ofMode(only);
      return {
        short: t("refSelfMode", { matches, mode }),
        line: t("referenceLine.selfMode", { matches, mode }),
        sentence: said(t("referenceMode", { matches, rounds, mode, ...span })),
        other,
      };
    }
    return {
      short: t("refSelf", { matches }),
      line: t("referenceLine.self", { matches }),
      sentence: t("reference", { matches, rounds, ...span }),
      other: null,
    };
  }
  if (reference.kind === "level") {
    const low = number(reference.level_low, locale);
    const high = number(reference.level_high, locale);
    const { matches } = reference;
    const other =
      why === "level" && reference.modes?.[0]
        ? t("otherLevel", { mode: ofMode(reference.modes[0]) })
        : null;
    // Its own words for each: a FACEIT player is never said to be compared with Premier players.
    return reference.modes?.[0] === "faceit"
      ? {
          short: t("refLevelFaceit", { low, high }),
          line: t("referenceLine.levelFaceit", { low, high }),
          sentence: t("levelReferenceFaceit", { low, high, matches }),
          other,
        }
      : {
          short: t("refLevel", { low, high }),
          line: t("referenceLine.level", { low, high }),
          sentence: t("levelReference", { low, high, matches }),
          other,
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
    other: null,
  };
}

/**
 * What the session is compared to, on one line (cut short on a narrow phone rather than wrapped);
 * a click unfolds the whole sentence: the dates, the rounds, why other modes are in it. A reference
 * of other modes than the session's says so under it, unasked.
 */
export async function ReferenceLine({
  named,
}: {
  named: Awaited<ReturnType<typeof describeReference>>;
}) {
  const t = await getTranslations("sessions");
  return (
    <div className="text-sm">
      <details className="group/ref text-muted-foreground">
        <summary
          className={cn(
            "flex w-fit max-w-full cursor-pointer list-none items-center gap-2 hover:text-foreground [&::-webkit-details-marker]:hidden",
            HIT,
          )}
        >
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
        <p className="mt-1 max-w-prose pl-6">{named.sentence}</p>
      </details>
      {named.other && <p className="mt-0.5 max-w-prose pl-6">{named.other}</p>}
    </div>
  );
}
