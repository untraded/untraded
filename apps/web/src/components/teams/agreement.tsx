// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronRight, OctagonX } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { consentSections } from "@/lib/consent";
import { operator } from "@/lib/site";

/** Whether the site has this version of the team agreement in its messages. */
export async function knowsAgreement(version: string): Promise<boolean> {
  return (await getTranslations("teamAgreement")).has(`v${version}.title`);
}

/**
 * The team agreement of one version, as the player agrees to it, for the team it names: what
 * matters most in a few lines, then the full text, folded, one press away. The full text is the
 * one they agree to: the box names it, and its headings show what it holds before it is opened.
 */
export async function AgreementText({ version, team }: { version: string; team: string }) {
  const t = await getTranslations("teamAgreement");
  const key = `v${version}`;
  const line = (path: string) =>
    t.rich(`${key}.${path}`, {
      team,
      b: (chunks: ReactNode) => <strong className="font-semibold">{chunks}</strong>,
    });
  const text = t.raw(key) as Record<string, unknown> & { short: Record<string, string> };
  const sections = consentSections(text);
  return (
    <Panel title={t(`${key}.title`, { team })} bodyClassName="flex flex-col gap-4 sm:px-5 sm:py-4">
      <ul className="flex max-w-[70ch] flex-col gap-2.5 text-[0.9375rem] leading-relaxed">
        {Object.keys(text.short).map((item) => (
          <li key={item}>{line(`short.${item}`)}</li>
        ))}
      </ul>
      <details className="group max-w-[70ch] rounded-md border border-border">
        <summary className="flex cursor-pointer list-none items-start gap-2 rounded-md px-3 py-2.5 hover:bg-muted [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
          />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-semibold">{t("full")}</span>
            <span className="text-[0.8125rem] text-muted-foreground group-open:hidden">
              {sections.map((section) => t(`${key}.${section}.title`)).join(" · ")}
            </span>
          </span>
        </summary>
        <article
          aria-label={t("textLabel")}
          className="flex flex-col gap-4 border-t border-line-soft px-3 py-3 text-[0.9375rem] leading-relaxed sm:px-4"
        >
          <p>{line("lead")}</p>
          {sections.map((section) => {
            const raw = t.raw(`${key}.${section}`) as Record<string, string>;
            const items = Object.keys(raw).filter((name) => /^i\d+$/.test(name));
            return (
              <section key={section} className="flex flex-col gap-1.5">
                <h3 className="font-semibold">{line(`${section}.title`)}</h3>
                {"lead" in raw && <p>{line(`${section}.lead`)}</p>}
                {"body" in raw && <p>{line(`${section}.body`)}</p>}
                {items.length > 0 && (
                  <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-muted-foreground">
                    {items.map((item) => (
                      <li key={item}>{line(`${section}.${item}`)}</li>
                    ))}
                  </ul>
                )}
                {"after" in raw && <p>{line(`${section}.after`)}</p>}
              </section>
            );
          })}
        </article>
      </details>
      <p className="text-[0.8125rem] text-muted-foreground">{t(`${key}.version`)}</p>
    </Panel>
  );
}

/**
 * The box, never ticked for the player, and the button that sends it with the version they read.
 * The browser asks for the box; the action checks it again (`agreedVersion`).
 */
export async function AgreeForm({
  action,
  hidden,
  version,
  team,
  submit,
  error,
  decline,
  children,
}: {
  action: (formData: FormData) => Promise<void>;
  /** What else the form sends: the invitation's token, or the team's slug. */
  hidden: Record<string, string>;
  version: string;
  team: string;
  submit: string;
  /** Why the last try was refused, said next to the box. */
  error?: string | null;
  /** The other answer, beside the button: a link that sends nothing. */
  decline?: ReactNode;
  children?: ReactNode;
}) {
  const t = await getTranslations("teamAgreement");
  return (
    <form action={action} className="flex flex-col items-start gap-3">
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <input type="hidden" name="text_version" value={version} />
      {children}
      <label className="flex max-w-[70ch] cursor-pointer gap-3 rounded-md border border-border bg-background p-3 text-[0.9375rem] has-checked:border-foreground has-aria-invalid:border-destructive">
        <input
          type="checkbox"
          name="agree"
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "agree-error" : undefined}
          className="mt-1 size-4 shrink-0 accent-primary"
        />
        <span className="min-w-0 break-words">{t(`v${version}.box`, { team })}</span>
      </label>
      {error && (
        <p
          id="agree-error"
          role="alert"
          className="flex max-w-prose items-start gap-2 text-sm text-destructive"
        >
          <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {error}
        </p>
      )}
      <div className="flex max-w-full flex-wrap items-center gap-2.5">
        <Button type="submit" className="h-auto min-h-9 max-w-full py-1.5 whitespace-normal">
          {submit}
        </Button>
        {decline}
      </div>
    </form>
  );
}

/** The instance asks for a version this site has no text for: nothing to agree to, whom to tell. */
export async function UnknownAgreement({ version }: { version: string }) {
  const [t, welcome] = await Promise.all([
    getTranslations("teamAgreement"),
    getTranslations("welcome"),
  ]);
  return (
    <p role="alert" className="max-w-prose text-sm text-destructive">
      {t("unknownText", { version, email: operator().email ?? welcome("emailUnset") })}
    </p>
  );
}
