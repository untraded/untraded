// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A lineup's clip, played by the browser's own player: its controls work with the keyboard (play,
 * seek, full screen) and with assistive technologies. The file is the API's, read through the
 * site's relay with range requests; it has no sound. A clip that cannot be read (deleted since,
 * the clip store away) says so in place of an empty player.
 */
export function LineupVideo({
  src,
  poster,
  label,
  unplayable,
}: {
  src: string;
  poster: string | null;
  label: string;
  unplayable: string;
}) {
  const [failed, setFailed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  // The browser may have given up on the file before the page took over: its error is read then.
  useEffect(() => {
    if (video.current?.error) setFailed(true);
  }, []);
  if (failed) {
    return (
      <p
        role="status"
        className="flex aspect-video items-center justify-center rounded-md border border-dashed border-border bg-background px-4 text-center text-sm text-muted-foreground"
      >
        {unplayable}
      </p>
    );
  }
  return (
    // No captions: a lineup's clip has no sound (the API removes it), and it plays muted.
    <video
      ref={video}
      controls
      loop
      muted
      playsInline
      preload="metadata"
      poster={poster ?? undefined}
      aria-label={label}
      src={src}
      onError={() => setFailed(true)}
      className="aspect-video w-full rounded-md bg-black"
    />
  );
}
