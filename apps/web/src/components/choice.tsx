// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** A few options side by side, the current one pressed. A plain form: each option posts its value
 * to a server action, so no client JavaScript is needed. */
export function Choice({
  action,
  name,
  value,
  options,
  label,
  labelled = false,
}: {
  action: (formData: FormData) => Promise<void>;
  name: string;
  value: string;
  options: { value: string; label: string }[];
  label: string;
  /** Writes the label before the options, where nothing around says what they choose. */
  labelled?: boolean;
}) {
  const choice = (
    <form
      action={action}
      aria-label={label}
      className="inline-flex shrink-0 border border-border bg-card p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="submit"
          name={name}
          value={option.value}
          aria-pressed={option.value === value}
          className="h-7 px-2.5 text-[0.8125rem] text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground pointer-coarse:h-11"
        >
          {option.label}
        </button>
      ))}
    </form>
  );
  if (!labelled) return choice;
  return (
    <div className="flex shrink-0 items-center gap-2.5">
      {/* The form's own name, already read with it. */}
      <span aria-hidden="true" className="text-sm text-muted-foreground">
        {label}
      </span>
      {choice}
    </div>
  );
}
