// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Panel } from "@/components/ui/panel";
import { DemoUploadNote } from "@/components/upload/demo-note";
import { FaceitPanel } from "@/components/upload/faceit-panel";
import { RefreshWhile } from "@/components/upload/refresh-while";
import { UploadForm } from "@/components/upload/upload-form";
import { uploadLabels } from "@/components/upload/upload-labels";
import { UploadRow } from "@/components/upload/upload-row";
import type { Locale } from "@/i18n/locale";
import { findExtension, getMe, getUploads } from "@/lib/api";
import { bytes } from "@/lib/format";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("upload"))("title") };
}

/**
 * Sending a demo (FACEIT, ESEA, a scrim, or a Premier match the bot missed): why it would be
 * refused, or have to wait, said before sending; the FACEIT matches the extension can import, where
 * the instance takes its links; the form (first for a player who comes to send a file,
 * `SEND_FILES`); then what became of each demo sent in the last 30 days, refreshed while one is
 * being analysed. Each block is a panel. No context bar: the page is about no session or match, and
 * what it watches (the analyses under way) is its own last panel.
 */
export default async function UploadPage({
  searchParams,
}: {
  searchParams: Promise<{ files?: string }>;
}) {
  const filesFirst = (await searchParams).files === "first";
  const [list, me, extension] = await Promise.all([getUploads(), getMe(), findExtension()]);
  if (!list) redirect("/");
  const t = await getTranslations("upload");
  const locale = (await getLocale()) as Locale;
  const max = bytes(list.max_bytes, locale);
  const labels = await uploadLabels(max, false);
  const refusal = list.refusal;
  const processing = list.items.some(
    (item) => item.state === "processing" || item.state === "fetching",
  );
  const faceit = extension?.enabled === true && !me?.demo;
  const header = (
    <header className="flex flex-col gap-1.5">
      <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
      <p className="max-w-prose">{t(faceit ? "shortFaceit" : "short")}</p>
      {/* Whose match it becomes: to read before sending, never behind a fold. */}
      <p className="max-w-prose text-sm text-muted-foreground">
        {t(list.faceit_checked ? "countsShared" : "countsAlone")}
      </p>
      {/* The rest, once: what to send, how long it takes. */}
      <details className="max-w-prose text-muted-foreground">
        <summary className="w-fit cursor-pointer py-1 text-sm underline decoration-dotted underline-offset-4 hover:text-foreground">
          {t("more")}
        </summary>
        <p className="mt-1">{t(faceit ? "leadFaceit" : "lead")}</p>
      </details>
    </header>
  );
  const form = (disabled: boolean) => (
    <Panel title={t(faceit ? "fileManual" : "file")}>
      <UploadForm
        maxBytes={list.max_bytes}
        left={list.left ?? null}
        secondary={faceit && !filesFirst}
        disabled={disabled}
        locale={locale}
        labels={labels}
      />
    </Panel>
  );

  const importing = faceit && (
    <FaceitPanel
      extension={extension}
      uploads={list}
      secondary={filesFirst}
      account={me?.display_name ?? ""}
    />
  );

  // The read-only demo: the page as an account has it, disabled, so the feature can be found.
  if (me?.demo) {
    return (
      <section className="flex max-w-3xl flex-col gap-7">
        {header}
        <DemoUploadNote />
        {form(true)}
      </section>
    );
  }

  return (
    <section className="flex max-w-3xl flex-col gap-7">
      {header}

      {refusal && (
        // Said before the form, which it disables: a status, so it is read when the page opens.
        <div role="status">
          {/* Not in the colour of a problem while demos are only waiting for their turn. */}
          <Panel
            title={t(`refusals.${refusal}.title`)}
            className={refusal === "busy" ? undefined : "border-l-[3px] border-l-loss pl-4"}
          >
            <p className="text-sm text-muted-foreground">
              {t(`refusals.${refusal}.text`)}{" "}
              {refusal === "consent" && (
                <Link href="/settings" className="text-link underline underline-offset-3">
                  {t("openSettings")}
                </Link>
              )}
            </p>
          </Panel>
        </div>
      )}

      {!filesFirst && importing}
      {/* Too many analyses under way: the files chosen wait for one to end. */}
      <div id="files" tabIndex={-1} className="scroll-mt-4 outline-none">
        {form(refusal !== null && refusal !== "busy")}
      </div>
      {filesFirst && importing}

      <Panel title={t("history")} aside={t("historyHint")} flush>
        {list.items.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul>
            {list.items.map((item) => (
              <UploadRow key={item.upload_id} item={item} matchHref={`/matches/${item.match_id}`} />
            ))}
          </ul>
        )}
      </Panel>
      <RefreshWhile active={processing} />
    </section>
  );
}
