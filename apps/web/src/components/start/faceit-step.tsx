// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ExtensionPanel } from "@/components/extension/extension-panel";
import { FormClosed } from "@/components/extension/import-ways";
import { SendLink } from "@/components/extension/send-link";
import { setUpLabels } from "@/components/extension/setup-labels";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { ExtensionState, UploadList } from "@/lib/api";
import { SEND_FILES } from "@/lib/upload";

/**
 * Bringing one's FACEIT matches in, on `/welcome`: the settings' own panel, which knows the
 * browser (the extension installed and linked on the spot, or what works without it). On a phone,
 * the way to a computer. Where the instance does not take the extension's links, the file.
 */
export async function FaceitStep({
  extension,
  uploads,
}: {
  extension: ExtensionState | null;
  uploads: UploadList | null;
}) {
  const [t, setUp] = await Promise.all([getTranslations("start"), setUpLabels(uploads)]);
  const uploadsOff = uploads?.refusal === "off";
  if (!extension?.enabled) {
    return (
      <Panel title={t("faceitFile")} bodyClassName="flex flex-col items-start gap-3">
        <p className="max-w-prose text-[0.9375rem]">
          {t(uploadsOff ? "faceitNone" : "faceitFileLead")}
        </p>
        {!uploadsOff &&
          (setUp.ways.closed ? (
            <FormClosed closed={setUp.ways.closed} />
          ) : (
            <Link href={SEND_FILES} className={buttonVariants()}>
              {t("sendDemo")}
            </Link>
          ))}
      </Panel>
    );
  }
  return (
    <>
      {/* A phone is known by its screen from the first paint; the panel itself tells a tablet. */}
      <div className="hidden pointer-coarse:max-md:block">
        <Panel title={setUp.computer.title}>
          <SendLink labels={setUp.computer} />
        </Panel>
      </div>
      <div className="pointer-coarse:max-md:hidden">
        <ExtensionPanel
          extension={extension}
          demo={false}
          uploads={uploads}
          title={t("faceitTitle")}
          alone
        />
      </div>
    </>
  );
}
