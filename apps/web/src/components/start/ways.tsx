// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { buttonVariants } from "@/components/ui/button";
import type { ExtensionState, Me } from "@/lib/api";
import { cn } from "@/lib/cn";
import { type FaceitWay, faceitWay, SHOP_NAMES, safeInstall, shopsOf } from "@/lib/extension";
import type { Start } from "@/lib/onboarding";
import { SEND_FILES } from "@/lib/upload";

/** The next action of each way FACEIT matches come in; `null`: none on this instance. No browser is
 * named by the action: the page does not know it, and the step behind it does. */
export const FACEIT_ACTIONS = {
  import: "seeMatches",
  unused: "resume",
  install: "setUpExtension",
  either: "importFaceit",
  only: "importFaceit",
  file: "sendDemo",
  ask: "importFaceit",
  none: null,
} as const satisfies Record<FaceitWay, string | null>;

const FACEIT_TEXTS = {
  import: "wayImport",
  unused: "wayUnused",
  install: "wayExtension",
  either: "wayEither",
  only: "wayOnly",
  file: "wayFile",
  ask: "wayAsk",
} as const satisfies Record<Exclude<FaceitWay, "none">, string>;

/**
 * How the player's matches come in, one row per way, each with its next action: FACEIT (as far as
 * this instance and the extension's link go, `faceitWay`) and Premier (give the codes). A way with nothing
 * left to do has no row. The way the player chose comes first, with the page's main button unless
 * the page has another (`quiet`).
 */
export async function Ways({
  me,
  extension,
  uploadsOff,
  start,
  quiet = false,
}: {
  me: Me;
  extension: ExtensionState | null;
  uploadsOff: boolean;
  start: Start | null;
  quiet?: boolean;
}) {
  const t = await getTranslations("start");
  const by = faceitWay(extension, uploadsOff);
  const shops = extension ? shopsOf(safeInstall(extension.install)) : [];
  const browser = shops[0] ? SHOP_NAMES[shops[0]] : "";
  const faceit = by !== "none" && {
    key: "faceit",
    name: "FACEIT",
    text: t(FACEIT_TEXTS[by], { browser }),
    href: !extension?.enabled
      ? SEND_FILES
      : by === "import"
        ? "/upload#faceit"
        : "/welcome?play=faceit",
    action: t(FACEIT_ACTIONS[by]),
  };
  // Paused, by a withdrawn consent or by an admin: the site cannot tell, so it offers no way to
  // lift the pause.
  const paused = me.source !== null && !me.source.enabled;
  const premier = (me.source === null || paused) && {
    key: "premier",
    name: "Premier",
    text: t(paused ? "wayPaused" : me.can_add_source ? "wayCodes" : "wayOperator"),
    href: !paused && me.can_add_source ? "/welcome?play=premier" : null,
    action: t("giveCodes"),
  };
  const ways = (start === "premier" ? [premier, faceit] : [faceit, premier]).filter(
    (way) => way !== false,
  );
  const main = quiet ? undefined : ways.find((way) => way.href)?.key;
  if (ways.length === 0) return null;
  return (
    <ul className="border-t border-line-soft">
      {ways.map((way) => (
        <li
          key={way.key}
          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-b border-line-soft py-3 last:border-b-0 last:pb-0"
        >
          <div className="min-w-0 flex-1 basis-64">
            <h3 className="text-sm font-semibold">{way.name}</h3>
            <p className="max-w-prose text-sm text-muted-foreground">{way.text}</p>
          </div>
          {way.href && (
            <Link
              href={way.href}
              className={cn(
                buttonVariants({ variant: way.key === main ? "default" : "outline" }),
                "max-md:w-full",
              )}
            >
              {way.action}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
