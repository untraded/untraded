// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Monitor } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ExtensionPanel } from "@/components/extension/extension-panel";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { ExtensionState } from "@/lib/api";
import { cn } from "@/lib/cn";
import { safeLink } from "@/lib/extension";

/**
 * Bringing one's FACEIT matches in, on `/welcome`: the extension, installed and linked on the spot
 * (the settings' own panel). On a phone, only that it happens on a computer. Without an install
 * address, or where the instance does not take the extension's links, sending the file instead.
 */
export async function FaceitStep({
  extension,
  uploadsOff,
}: {
  extension: ExtensionState | null;
  /** This server takes no demo at all. */
  uploadsOff: boolean;
}) {
  const t = await getTranslations("start");
  const file = (
    <Link
      href="/upload"
      className={cn(buttonVariants({ variant: extension?.enabled ? "outline" : "default" }))}
    >
      {t("sendDemo")}
    </Link>
  );
  if (!extension?.enabled) {
    return (
      <Panel title={t("faceitFile")} bodyClassName="flex flex-col items-start gap-3">
        <p className="max-w-prose text-[0.9375rem]">
          {t(uploadsOff ? "faceitNone" : "faceitFileLead")}
        </p>
        {!uploadsOff && file}
      </Panel>
    );
  }
  const { install, linked_at } = extension;
  const noInstall = !safeLink(install.firefox) && !safeLink(install.chrome);
  return (
    <>
      {/* A phone cannot run the extension: a narrow window with a mouse still can. */}
      <div className="hidden pointer-coarse:max-md:block">
        <Panel title={t("onComputer")} bodyClassName="flex items-start gap-3">
          <Monitor aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <p className="max-w-prose text-[0.9375rem]">{t("onComputerLead")}</p>
        </Panel>
      </div>
      <div className="flex flex-col gap-3.5 pointer-coarse:max-md:hidden">
        <p className="max-w-prose text-[0.9375rem]">{t("faceitLead")}</p>
        <ExtensionPanel extension={extension} demo={false} />
        {linked_at && (
          <Link
            href="/upload#faceit"
            className={cn(buttonVariants({ variant: "outline" }), "w-fit")}
          >
            {t("seeMatches")}
          </Link>
        )}
        {noInstall && !linked_at && (
          <Panel title={t("noInstall")} bodyClassName="flex flex-col items-start gap-3">
            <p className="max-w-prose text-sm text-muted-foreground">{t("noInstallLead")}</p>
            {file}
          </Panel>
        )}
      </div>
    </>
  );
}
