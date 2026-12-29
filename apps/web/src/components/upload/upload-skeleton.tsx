// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import {
  Loading,
  PanelSkeleton,
  RowsSkeleton,
  Skeleton,
  SkeletonLine,
} from "@/components/skeleton";
import { cn } from "@/lib/cn";

/**
 * An upload page while it loads, the player's or a team's: the title and its lead, the file
 * panel with its drop zone (the icon, its two lines and the button, at the real zone's paddings),
 * then the demos sent, as rows. The texts known before the page come from the page's own loading
 * file, in the player's language.
 */
export function UploadSkeleton({
  title,
  lead,
  more,
  file,
  fileHint,
  history,
  historyHint,
}: {
  title: string;
  lead: string;
  /** The fold under it, on the player's page. */
  more?: string;
  file: string;
  /** The rule a team's upload gives in the file panel's band. */
  fileHint?: string;
  history: string;
  historyHint: string;
}) {
  return (
    <section className="flex max-w-3xl flex-col gap-7">
      <header className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold md:text-[1.75rem]">{title}</h1>
        <p className={cn("max-w-prose", !more && "text-muted-foreground")}>{lead}</p>
        {more && (
          <div aria-hidden="true" className="max-w-prose text-sm">
            <SkeletonLine width="w-full" />
            <SkeletonLine width="w-3/5" />
          </div>
        )}
        {more && (
          <p className="py-1 text-sm text-muted-foreground underline decoration-dotted underline-offset-4">
            {more}
          </p>
        )}
      </header>
      <Loading className="flex flex-col gap-7">
        <PanelSkeleton title={file} note={fileHint} aside={null}>
          <div className="flex flex-col items-center gap-2.5 border-[1.5px] border-dashed border-border bg-background px-4 py-8">
            <Skeleton className="size-6" />
            <SkeletonLine width="w-48" />
            <div>
              <SkeletonLine className="text-[0.8125rem]" width="w-96 max-w-full" />
              <SkeletonLine className="text-[0.8125rem]" width="w-64 max-w-full" />
            </div>
            <Skeleton className="h-9 w-36" />
          </div>
        </PanelSkeleton>
        <PanelSkeleton title={history} note={historyHint} flush>
          <RowsSkeleton rows={3} />
        </PanelSkeleton>
      </Loading>
    </section>
  );
}
