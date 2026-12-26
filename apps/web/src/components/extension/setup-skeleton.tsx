// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SkeletonLine } from "@/components/skeleton";
import { type Install, SHOP_NAMES, shopsOf } from "@/lib/extension";
import { SEND_FILES } from "@/lib/upload";

const LINK = "text-link underline underline-offset-3";

/**
 * The place of the steps until the page knows its browser, a moment after it shows: nothing that
 * might be wrong for it. Without JavaScript it never knows: every way then, each naming its
 * browser (on `/welcome`; the upload page and the settings load behind a skeleton of their own,
 * which only JavaScript replaces).
 */
export async function SetUpSkeleton({
  install,
  uploadsOff,
}: {
  install: Install;
  uploadsOff: boolean;
}) {
  const t = await getTranslations("extension");
  return (
    <div className="px-3.5 py-3">
      <SkeletonLine className="text-sm" width="w-full max-w-prose" />
      <SkeletonLine className="text-sm" width="w-64 max-w-full" />
      <noscript>
        <p className="mt-2 text-sm">{t("noScript")}</p>
        <ul className="mt-1 list-disc pl-5 text-sm">
          {!uploadsOff && (
            <li>
              <Link href={SEND_FILES} className={LINK}>
                {t("ways.sendDemos")}
              </Link>
            </li>
          )}
          {shopsOf(install).map((shop) => (
            <li key={shop}>
              <a
                href={install[shop] ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                className={LINK}
              >
                {t("installOther", { browser: SHOP_NAMES[shop] })}
              </a>
            </li>
          ))}
        </ul>
      </noscript>
    </div>
  );
}
