// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { getSignup } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { signupLink } from "@/lib/signup";

/** Above a send form the read-only demo shows disabled: why, and how to get an account. */
export async function DemoUploadNote({ team = false }: { team?: boolean }) {
  const [demo, signup] = await Promise.all([getTranslations("demo"), getSignup()]);
  return (
    <div
      role="note"
      className="rounded-md border border-dashed border-border bg-card px-3.5 py-2.5 text-sm"
    >
      <p className="font-semibold">{demo("uploadAvailable")}</p>
      <p className="text-muted-foreground">
        {demo(team ? "teamUploadText" : "uploadText")}{" "}
        <a
          href={`${PUBLIC_API_PATH}/auth/steam`}
          className="text-link underline underline-offset-3"
        >
          {demo(signupLink(signup))}
        </a>
      </p>
    </div>
  );
}
