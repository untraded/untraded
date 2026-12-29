// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { ReliefStill } from "@/components/relief/relief-still";
import { ReliefProofLive } from "@/components/relief-proof-live";
import type { Theme } from "@/i18n/locale";
import { mapName } from "@/lib/format";
import { momentHref } from "@/lib/match";
import type { Proof } from "@/lib/proof-nav";
import { aboutDistance, isDrawn } from "@/lib/proof-view";

/** The picture's frame: a fixed ratio under the words, the height of the words beside them. */
const FRAME =
  "relative aspect-[4/3] overflow-hidden sm:aspect-[16/9] lg:aspect-auto lg:min-h-0 lg:flex-1";

/**
 * The proof of a finding on the model of its map: a picture of the bare model in the page as it is
 * sent, then, if the round has a replay, the round itself in the same frame, still on the moment.
 * For a finding about a distance, the line from the player to their closest teammate is on it.
 * Nothing plays here: the whole picture is a link to the round, at that moment. Nothing at all for
 * a map we have not drawn (`isDrawn`).
 */
export async function ReliefProof({
  proof,
  rule,
  session,
  me,
  theme,
  beside = false,
}: {
  proof: Proof;
  rule: string;
  /** The report's session: the round's page leads from one of its proofs to the next. */
  session: string;
  /** The player's Steam id. */
  me: string;
  theme: Theme;
  /** In a narrow column: the caption takes two lines from the start. */
  beside?: boolean;
}) {
  const { map, matchId, round, tick, event } = proof;
  if (!isDrawn(map)) return null;
  const t = await getTranslations("advice.proof");
  const place = { map: mapName(map), round };
  return (
    <ReliefProofLive
      still={<ReliefStill map={map} theme={theme} />}
      frame={FRAME}
      beside={beside}
      map={map}
      theme={theme}
      matchId={matchId}
      round={round}
      start={tick}
      event={event}
      me={me}
      distance={aboutDistance(rule)}
      href={momentHref(matchId, round, { tick, event, rule, session })}
      words={{
        caption: t("caption", place),
        // The distance is known once the round is read, in the browser.
        distance: t("distance", { ...place, metres: "{metres}" }),
        distanceTo: t("distanceTo", { ...place, metres: "{metres}", mate: "{mate}" }),
        open: t("open", { round }),
        you: t("you"),
        otherStorey: t("otherStorey"),
      }}
    />
  );
}

/** The bare model of a map, where there is no proof to show: a picture, and only that. */
export function ReliefBare({ map, theme }: { map: string | null; theme: Theme }) {
  if (!isDrawn(map)) return null;
  return (
    <div aria-hidden="true" className="flex flex-col">
      <div data-proof className={FRAME}>
        <ReliefStill map={map} theme={theme} />
      </div>
    </div>
  );
}
