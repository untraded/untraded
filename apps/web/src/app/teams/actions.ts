// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { apiSend, getMe, type Me, refusalCode, refusedField } from "@/lib/api";
import { GO_COOKIE } from "@/lib/go";
import { AGREEMENT_REQUIRED, agreedVersion, awaitsAgreement } from "@/lib/team-agreement";
import { joinPath, teamHref, teamsOf, validToken } from "@/lib/teams";

// The team's writes, as `docs/contrat-api-equipes.md` (HQ) names them. Every input is checked
// here before it reaches an API path; the API checks the permissions. A refusal comes back in the
// page's address as its code (`?error=last_owner`), never with anything else.

const SLUG = /^[a-z0-9-]{3,32}$/i;
const UUID = /^[0-9a-f-]{36}$/i;
const STEAM_ID = /^\d{17}$/;

/** The codes a team page knows how to say; anything else reads as `failed`. */
const KNOWN = new Set([
  "forbidden",
  "role_too_high",
  "last_owner",
  "member_must_agree",
  "not_a_member",
  "team_not_found",
  "read_only",
  "max_uses",
  "teams_closed",
  "name",
]);

/** Codes the API sends under another name than the site's message: the demo's refusal (403
 * `demo`) and the database's check of an invitation's uses. */
const ALIASES: Record<string, string> = { demo: "read_only", max_uses_invalid: "max_uses" };

function field(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

function slugOf(formData: FormData): string | null {
  const slug = field(formData, "slug");
  return SLUG.test(slug) ? slug.toLowerCase() : null;
}

/** Back to the members page, with what happened. */
function back(slug: string, outcome: { done: string } | { error: string }): never {
  const members = teamHref(slug, "members");
  revalidatePath(members);
  revalidatePath(teamHref(slug));
  const query = "done" in outcome ? `done=${outcome.done}` : `error=${outcome.error}`;
  redirect(`${members}?${query}#notice`);
}

function errorOf(result: Awaited<ReturnType<typeof apiSend>>): string {
  const raw = refusalCode(result);
  const code = raw ? (ALIASES[raw] ?? raw) : null;
  if (code && KNOWN.has(code)) return code;
  return result.status === 403 ? "forbidden" : "failed";
}

/** Gives a member another role. */
export async function changeRole(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const user = field(formData, "user_id");
  const role = field(formData, "role_id");
  if (!slug || !UUID.test(user) || !UUID.test(role)) return;
  const result = await apiSend(`/teams/${slug}/members/${encodeURIComponent(user)}`, "PATCH", {
    role_id: role,
  });
  // The rail and the workspace switcher read the user's own role: an owner stepping down sees
  // them change at once.
  if (result.ok) revalidatePath("/", "layout");
  back(slug, result.ok ? { done: "role" } : { error: errorOf(result) });
}

/** Removes a member from the team. */
export async function removeMember(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const user = field(formData, "user_id");
  if (!slug || !UUID.test(user)) return;
  const result = await apiSend(`/teams/${slug}/members/${encodeURIComponent(user)}`, "DELETE");
  back(slug, result.ok ? { done: "removed" } : { error: errorOf(result) });
}

/** Whether the team waits for the player's agreement: they have no members page to go back to. */
function waitsFor(me: Me | null, slug: string): boolean {
  return me !== null && teamsOf(me).some((w) => w.slug === slug && awaitsAgreement(w));
}

/** Leaves the team, its agreement given or not: the player removes themself (read here, never from
 * the form), then reads that it is done (`/teams?done=left`). */
export async function leaveTeam(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  if (!slug) return;
  const me = await getMe();
  if (!me) redirect("/");
  const result = await apiSend(`/teams/${slug}/members/${encodeURIComponent(me.id)}`, "DELETE");
  if (!result.ok) {
    if (waitsFor(me, slug)) {
      redirect(`${teamHref(slug, "agreement")}?leave=${errorOf(result)}#leave`);
    }
    back(slug, { error: errorOf(result) });
  }
  revalidatePath("/", "layout");
  redirect("/teams?done=left");
}

/** Hands the team over to another member, who becomes its owner. */
export async function handOver(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const user = field(formData, "user_id");
  if (!slug || !UUID.test(user)) return;
  const result = await apiSend(`/teams/${slug}/owner`, "POST", { user_id: user });
  if (result.ok) revalidatePath("/", "layout");
  back(slug, result.ok ? { done: "owner" } : { error: errorOf(result) });
}

/** Renames the team (`settings.edit`): 1 to 64 characters, spaces folded as the API does. */
export async function renameTeam(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const name = field(formData, "name").split(/\s+/).join(" ");
  if (!slug) return;
  if (name.length < 1 || name.length > 64) back(slug, { error: "name" });
  const result = await apiSend(`/teams/${slug}`, "PATCH", { name });
  if (result.ok) revalidatePath("/", "layout");
  back(
    slug,
    result.ok
      ? { done: "renamed" }
      : { error: refusedField(result) === "name" ? "name" : errorOf(result) },
  );
}

/** Deletes the team (`team.delete`, its owner without agreeing to its text), after the page's
 * confirmation, then the player reads that it is done (`/teams?done=deleted`). */
export async function deleteTeam(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  if (!slug) return;
  const result = await apiSend(`/teams/${slug}`, "DELETE");
  if (!result.ok) {
    if (waitsFor(await getMe(), slug)) {
      redirect(`${teamHref(slug, "agreement")}?delete=failed#delete`);
    }
    back(slug, { error: errorOf(result) });
  }
  revalidatePath("/", "layout");
  redirect("/teams?done=deleted");
}

/** Puts a member on the roster (`starter` or `standin`), or takes them off it (`off`). */
export async function setRoster(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const steamId = field(formData, "steam_id");
  const place = field(formData, "place");
  if (!slug || !STEAM_ID.test(steamId) || !["starter", "standin", "off"].includes(place)) return;
  const path = `/teams/${slug}/roster/${steamId}`;
  const result =
    place === "off" ? await apiSend(path, "DELETE") : await apiSend(path, "PUT", { role: place });
  back(slug, result.ok ? { done: "roster" } : { error: errorOf(result) });
}

/** Revokes an invitation link: it stops working at once. */
export async function revokeInvitation(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const id = field(formData, "invitation");
  if (!slug || !UUID.test(id)) return;
  const result = await apiSend(`/teams/${slug}/invitations/${encodeURIComponent(id)}`, "DELETE");
  back(slug, result.ok ? { done: "revoked" } : { error: errorOf(result) });
}

export type InviteLinkState = {
  /** The link's path on this site (`/join/<token>`), shown once: the API never gives it again. */
  path: string | null;
  error: string | null;
};

/** Creates an invitation link. Its token comes back in the form's state only, never in an
 * address or a log. */
export async function createInvitation(
  _: InviteLinkState,
  formData: FormData,
): Promise<InviteLinkState> {
  const slug = slugOf(formData);
  const role = field(formData, "role_id");
  const uses = Number(field(formData, "max_uses"));
  if (!slug || !UUID.test(role)) return { path: null, error: "failed" };
  if (!Number.isInteger(uses) || uses < 1 || uses > 20) return { path: null, error: "max_uses" };
  const result = await apiSend(`/teams/${slug}/invitations`, "POST", {
    role_id: role,
    max_uses: uses,
  });
  if (!result.ok) {
    return {
      path: null,
      error: refusedField(result) === "max_uses" ? "max_uses" : errorOf(result),
    };
  }
  const token = (result.data as { token?: unknown } | null)?.token;
  revalidatePath(teamHref(slug, "members"));
  return typeof token === "string" && token
    ? { path: joinPath(token), error: null }
    : { path: null, error: "failed" };
}

/** Shares the player's solo matches with a team, or stops, which takes no agreement. */
export async function setShareSolo(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  const share = field(formData, "share");
  if (!slug || !["on", "off"].includes(share)) return;
  const result = await apiSend(`/teams/${slug}/share-solo`, "PUT", { share: share === "on" });
  revalidatePath("/settings");
  redirect(result.ok ? "/settings#teams" : "/settings?share=failed#teams");
}

/** Agrees to a team's text, by the box and the version the player read: the team then opens. */
export async function agreeToTeam(formData: FormData): Promise<void> {
  const slug = slugOf(formData);
  if (!slug) return;
  const here = teamHref(slug, "agreement");
  const version = agreedVersion(formData);
  if (!version) redirect(`${here}?error=agree#answer`);
  const result = await apiSend(`/teams/${slug}/agreement`, "POST", { text_version: version });
  if (!result.ok) {
    const code = refusalCode(result);
    if (code === "consent_required") redirect("/welcome");
    const error =
      code === AGREEMENT_REQUIRED ? "version" : code === "demo" ? "read_only" : errorOf(result);
    redirect(`${here}?error=${error}#answer`);
  }
  revalidatePath("/", "layout");
  redirect(teamHref(slug));
}

/** Joins the team an invitation link leads to, on the player's explicit click: the box ticked, for
 * the version of the team's text they read. */
export async function acceptInvitation(formData: FormData): Promise<void> {
  const token = field(formData, "token");
  if (!validToken(token)) return;
  const here = joinPath(token);
  const version = agreedVersion(formData);
  if (!version) redirect(`${here}?error=agree#answer`);
  const result = await apiSend(`/team-invitations/${encodeURIComponent(token)}/accept`, "POST", {
    text_version: version,
  });
  if (!result.ok) {
    const code = refusalCode(result);
    const error =
      code === "invitation_invalid" ||
      code === "already_member" ||
      code === "consent_required" ||
      code === "teams_closed"
        ? code
        : code === AGREEMENT_REQUIRED
          ? "version"
          : code === "demo"
            ? "read_only"
            : "failed";
    redirect(`${here}?error=${error}${error === "version" ? "#answer" : ""}`);
  }
  // They came for the team: the next sign-in no longer leads to the FACEIT steps (`lib/go.ts`).
  (await cookies()).delete(GO_COOKIE);
  revalidatePath("/", "layout");
  const slug = (result.data as { slug?: unknown } | null)?.slug;
  redirect(typeof slug === "string" && SLUG.test(slug) ? teamHref(slug) : "/");
}
