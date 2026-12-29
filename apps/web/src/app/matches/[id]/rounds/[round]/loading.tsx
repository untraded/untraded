// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ClimateKept } from "@/components/climate";
import {
  CURVE,
  DOCK,
  FIRST,
  MORE,
  NOW,
  PLAYBACK,
  ROUND,
  SCRUB,
  SIDE,
  STAGE,
  TRAIL,
  TRANSPORT,
  VIEWS,
  WORDS,
} from "@/components/replay/round-layout";
import { CreditsWaiting, EventsWaiting, TeamsWaiting } from "@/components/replay/waiting";
import { NavWaiting, WordsWaiting } from "@/components/replay/words-waiting";
import { Loading, Skeleton, SkeletonLine } from "@/components/skeleton";
import { PANEL_HEAD, PANEL_TITLE } from "@/components/ui/panel";
import { WithoutScript } from "@/components/without-script";

/**
 * A round's page while it loads, laid out as `RoundPlayer` is: the words, the model's place left
 * empty (its picture comes with the page, which knows the map) in the light of the round before, the
 * controls, the curve and what
 * happened.
 */
export default function RoundLoading() {
  return (
    <>
      <ClimateKept />
      <WithoutScript shell />
      <Loading className={ROUND}>
        <div className={FIRST}>
          <div className={WORDS}>
            <SkeletonLine className="mb-2 text-[0.8125rem] max-md:hidden" width="w-52" />
            <SkeletonLine className="text-xl leading-tight" width="w-44" />
            <WordsWaiting />
          </div>
          <NavWaiting over />
          <div className={STAGE} />
          <NavWaiting over={false} />
        </div>
        <div className={DOCK}>
          <div className={PLAYBACK}>
            <div className={TRANSPORT}>
              <Skeleton className="h-10 w-13 md:w-30 pointer-coarse:h-11" />
              <Skeleton className="ml-2 h-6 w-56" />
            </div>
            <div className={NOW}>
              <Skeleton className="h-9 w-full md:w-40" />
            </div>
            <div className={SCRUB}>
              <Skeleton className={CURVE} />
            </div>
          </div>
          <div className={VIEWS}>
            <span className="flex min-h-10 items-center max-md:flex-1 pointer-coarse:min-h-11">
              <Skeleton className="h-6 w-72 max-w-full" />
            </span>
          </div>
        </div>
        <div className={TRAIL}>
          <SkeletonLine className="text-[0.8125rem]" width="w-52" />
        </div>
        <div className={SIDE}>
          <div>
            <SkeletonLine className="pb-2 text-[1.0625rem] leading-tight" width="w-40" />
            <EventsWaiting />
          </div>
        </div>
        <div className={MORE}>
          {[<TeamsWaiting key="teams" />, <CreditsWaiting key="credits" />].map((body) => (
            <div key={body.key}>
              <div className={PANEL_HEAD}>
                <SkeletonLine className={PANEL_TITLE} width="w-40" />
              </div>
              <div className="py-4">{body}</div>
            </div>
          ))}
        </div>
      </Loading>
    </>
  );
}
