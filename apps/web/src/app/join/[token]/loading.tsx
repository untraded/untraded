// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Loading, PanelSkeleton, Skeleton, SkeletonLine } from "@/components/skeleton";

/** An invitation while it is looked up: the team, the role, what is left to do. Without a title: the
 * link may turn out to be closed. */
export default function JoinLoading() {
  return (
    <section className="mx-auto flex max-w-xl flex-col gap-4 py-6">
      <Loading>
        <PanelSkeleton aside={null} bodyClassName="flex flex-col gap-4">
          <div>
            <SkeletonLine className="text-lg" width="w-64 max-w-full" />
            <SkeletonLine className="text-sm" width="w-40" />
          </div>
          <Skeleton className="h-9 w-48" />
        </PanelSkeleton>
      </Loading>
    </section>
  );
}
