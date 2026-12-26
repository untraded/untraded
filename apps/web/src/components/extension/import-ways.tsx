// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ExternalLink } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { CopyField } from "@/components/extension/copy-field";
import { useStepsAddress } from "@/components/extension/use-browser";
import { buttonVariants } from "@/components/ui/button";
import { SHOP_NAMES, type Shop } from "@/lib/extension";
import { FACEIT_SITE } from "@/lib/site";
import { CHOOSE_FILES } from "@/lib/upload";

/** `{browser}` is this browser, and `{other}` the one the extension is for. */
export interface ImportWaysLabels {
  file: string;
  fileSteps: { watch: string; keep: string; send: string };
  openFaceit: string;
  newTab: string;
  /** The formats and the largest size, already filled in; `null` when the size is not known. */
  limits: string | null;
  sendDemos: string;
  /** Why no file is taken now, said in place of the button; `openSettings` when it is settled
   * there. */
  closed: { text: string; openSettings: string | null } | null;
  exists: string;
  thisBrowser: string;
  /** No install link at all here. */
  noInstall: string;
  used: string;
  extensionLead: string;
  /** `install` with `{button}`: what the install button says there. */
  extensionSteps: { get: string; open: string; install: string };
  installFor: string;
  address: string;
  copy: string;
  copied: string;
  copyByHand: string;
}

/**
 * For a player whose browser has no extension to install here. First what works right now, in this
 * browser: the demo's file, when the server takes files. Then, plainly, which browser the
 * extension is for and not this one, with the whole way there. No link to the other browser's shop:
 * opened from here, it would offer to download that browser instead.
 */
export function ImportWays({
  browser,
  shops,
  used,
  uploadHref,
  labels,
}: {
  /** This browser's name, when known. */
  browser: string | null;
  /** The shops this instance has a link for. */
  shops: Shop[];
  /** The extension already works in another browser. */
  used: boolean;
  /** Where to send files; `null` when this server takes none. An anchor when the form is on this
   * very page: the button then opens the form's own choice of files, and the form says itself why
   * it takes none. */
  uploadHref: string | null;
  labels: ImportWaysLabels;
}) {
  const address = useStepsAddress();
  const below = uploadHref?.startsWith("#");
  // One name is enough: for a browser that is neither, Chrome is the likelier one to be there.
  const shop = shops.at(-1);
  const other = shop ? SHOP_NAMES[shop] : "";
  const fill = (text: string) =>
    text
      .replaceAll("{browser}", browser ?? labels.thisBrowser)
      .replaceAll("{other}", other)
      .replaceAll("{button}", labels.installFor.replace("{browser}", other));
  return (
    <div className="flex flex-col">
      {uploadHref && (
        <Way title={fill(labels.file)}>
          <ol className={STEPS}>
            <li>
              {labels.fileSteps.watch}{" "}
              <a
                href={FACEIT_SITE}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 whitespace-nowrap text-link underline underline-offset-3"
              >
                {labels.openFaceit}
                <ExternalLink aria-hidden="true" className="size-3" />
                <span className="sr-only"> {labels.newTab}</span>
              </a>
            </li>
            <li>{labels.fileSteps.keep}</li>
            <li>{labels.fileSteps.send}</li>
          </ol>
          {!labels.closed ? (
            <Link
              href={uploadHref}
              onClick={(event) => {
                const choose = below && document.getElementById(CHOOSE_FILES);
                if (!choose) return;
                event.preventDefault();
                choose.focus();
                choose.click();
              }}
              className={buttonVariants({ variant: used || below ? "outline" : "default" })}
            >
              {labels.sendDemos}
            </Link>
          ) : (
            !below && <FormClosed closed={labels.closed} />
          )}
          {labels.limits && (
            <p className="text-[0.8125rem] text-muted-foreground">{labels.limits}</p>
          )}
        </Way>
      )}
      {!shop ? (
        <p className={ROW}>{labels.noInstall}</p>
      ) : (
        <Way title={fill(labels.exists)}>
          {used ? (
            <p className="max-w-prose text-sm">{labels.used}</p>
          ) : (
            <>
              <p className="max-w-prose text-sm">{labels.extensionLead}</p>
              <ol className={STEPS}>
                <li>{fill(labels.extensionSteps.get)}</li>
                <li>{fill(labels.extensionSteps.open)}</li>
                <li>{fill(labels.extensionSteps.install)}</li>
              </ol>
              <div className="w-full max-w-md">
                <CopyField
                  label={fill(labels.address)}
                  value={address}
                  copy={labels.copy}
                  copied={labels.copied}
                  byHand={labels.copyByHand}
                />
              </div>
            </>
          )}
        </Way>
      )}
    </div>
  );
}

/** Why no file is taken now. */
export function FormClosed({ closed }: { closed: NonNullable<ImportWaysLabels["closed"]> }) {
  return (
    <p className="max-w-prose rounded-md border border-l-[3px] border-border border-l-loss bg-background px-3 py-2 text-sm">
      {closed.text}{" "}
      {closed.openSettings && (
        <Link href="/settings#consent" className="text-link underline underline-offset-3">
          {closed.openSettings}
        </Link>
      )}
    </p>
  );
}

const ROW = "border-t border-line-soft px-3.5 py-3 text-sm first:border-t-0";
const STEPS =
  "flex max-w-prose list-decimal flex-col gap-1.5 pl-5 text-sm marker:font-semibold marker:tabular-nums";

function Way({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col items-start gap-2.5 border-t border-line-soft px-3.5 py-3.5 first:border-t-0">
      <h3 className="text-[0.9375rem] font-semibold">{title}</h3>
      {children}
    </section>
  );
}
