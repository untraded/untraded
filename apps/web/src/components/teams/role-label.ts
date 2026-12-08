// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { isRoleTemplate } from "@/lib/team-roles";
import { isDefaultRole } from "@/lib/teams";

/** A role's name as shown: the four default roles and those of the catalogue of templates
 * translated, any other as the team named it. */
export function roleLabel(t: (key: string) => string, name: string): string {
  if (isDefaultRole(name)) return t(`roles.${name}`);
  return isRoleTemplate(name) ? t(`roleEditor.names.${name}`) : name;
}
