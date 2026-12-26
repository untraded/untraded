// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { apiSend, refusalCode, refusedField } from "@/lib/api";

export type InviteState = {
  error: "steam_id" | "display_name" | "exists" | "failed" | null;
  /** The name of the player just invited, to confirm it. */
  invited: string | null;
  steam_id: string;
  display_name: string;
};

/** Invites a Steam account to the beta: its first sign-in creates the player. */
export async function invite(_: InviteState, formData: FormData): Promise<InviteState> {
  const body = {
    steam_id: String(formData.get("steam_id") ?? "").trim(),
    display_name: String(formData.get("display_name") ?? "").trim(),
  };
  const result = await apiSend("/admin/invitations", "POST", body);
  if (!result.ok) {
    const field = refusedField(result);
    const error =
      field === "steam_id" || field === "display_name"
        ? field
        : result.status === 409
          ? "exists"
          : "failed";
    return { error, invited: null, ...body };
  }
  revalidatePath("/admin");
  return { error: null, invited: body.display_name, steam_id: "", display_name: "" };
}

/** Withdraws an invitation nobody used yet. */
export async function revokeInvitation(formData: FormData): Promise<void> {
  const steamId = String(formData.get("steam_id"));
  if (/^\d{17}$/.test(steamId)) {
    await apiSend(`/admin/invitations/${steamId}`, "DELETE");
  }
  revalidatePath("/admin");
}

/**
 * Invites the Steam account of a request, under the name the admin gives it; the API removes the
 * request. Says in the page's address when it failed: `request=name`, `exists` or `failed`.
 */
export async function inviteRequest(formData: FormData): Promise<void> {
  const body = {
    steam_id: String(formData.get("steam_id") ?? "").trim(),
    display_name: String(formData.get("display_name") ?? "").trim(),
  };
  const result = await apiSend("/admin/invitations", "POST", body);
  revalidatePath("/admin");
  if (!result.ok) {
    const field = refusedField(result);
    redirect(
      `/admin?request=${field === "display_name" ? "name" : result.status === 409 ? "exists" : "failed"}`,
    );
  }
}

/** Dismisses a request without inviting: the account may ask again. */
export async function dismissRequest(formData: FormData): Promise<void> {
  const steamId = String(formData.get("steam_id"));
  if (/^\d{17}$/.test(steamId)) {
    await apiSend(`/admin/invitation-requests/${steamId}`, "DELETE");
  }
  revalidatePath("/admin");
}

const SOURCE = /^[0-9a-f-]{36}$/;

/**
 * Pauses, resumes or removes how the collector follows a player (`intent` in the form). Says in
 * the page's address when a source could not be resumed: `resume=consent` (409 `no_consent`: the
 * player withdrew it meanwhile, say) or `failed`; the next action that works clears it (`noted`).
 */
export async function changeSource(formData: FormData): Promise<void> {
  const id = String(formData.get("source"));
  const intent = String(formData.get("intent"));
  if (!SOURCE.test(id)) return;
  if (intent === "pause" || intent === "resume") {
    const result = await apiSend(`/admin/sources/${id}/${intent}`, "POST");
    if (intent === "resume" && !result.ok) {
      revalidatePath("/admin");
      redirect(`/admin?resume=${refusalCode(result) === "no_consent" ? "consent" : "failed"}`);
    }
  } else if (intent === "remove") {
    await apiSend(`/admin/sources/${id}`, "DELETE");
  }
  revalidatePath("/admin");
  if (formData.get("noted") === "1") redirect("/admin");
}

const STEAM_ID = /^\d{17}$/;

function eraseRefusal(result: Awaited<ReturnType<typeof apiSend>>): string {
  if (result.status === 404) return "missing";
  if (result.status !== 409) return "failed";
  return refusalCode(result) === "owner_must_hand_over" ? "owner" : "self";
}

/**
 * Erases a player and their data (not undone). Says how it went in the page's address: `erased`,
 * or `erase=missing` (404), `owner` (409 `owner_must_hand_over`: they own a team), `self` (another
 * 409: one's own account goes through the settings), `failed`. Keeps the demo accounts shown
 * when they were (`demo=1`).
 */
export async function erasePlayer(formData: FormData): Promise<void> {
  const steamId = String(formData.get("steam_id"));
  if (!STEAM_ID.test(steamId)) return;
  const result = await apiSend(`/admin/players/${steamId}`, "DELETE");
  revalidatePath("/admin");
  const demo = formData.get("demo") === "1" ? "&demo=1" : "";
  redirect(result.ok ? `/admin?erased=1${demo}` : `/admin?erase=${eraseRefusal(result)}${demo}`);
}

export type CreateTeamState = {
  error:
    | "name"
    | "slug_invalid"
    | "slug_taken"
    | "owner_format"
    | "owner_unknown"
    | "teams_closed"
    | "failed"
    | null;
  /** The name of the team just created, to confirm it. */
  created: string | null;
  name: string;
  slug: string;
  owner_steam_id: string;
};

/** Creates a team and names its owner, a player who has signed in already. */
export async function createTeam(_: CreateTeamState, formData: FormData): Promise<CreateTeamState> {
  const body = {
    name: String(formData.get("name") ?? "").trim(),
    slug: String(formData.get("slug") ?? "")
      .trim()
      .toLowerCase(),
    owner_steam_id: String(formData.get("owner_steam_id") ?? "").trim(),
  };
  if (!body.name || body.name.length > 64) return { error: "name", created: null, ...body };
  if (!/^\d{17}$/.test(body.owner_steam_id)) {
    return { error: "owner_format", created: null, ...body };
  }
  const result = await apiSend("/admin/teams", "POST", body);
  if (!result.ok) {
    const code = refusalCode(result);
    const error =
      code === "slug_invalid" ||
      code === "slug_taken" ||
      code === "owner_unknown" ||
      code === "teams_closed"
        ? code
        : refusedField(result) === "name"
          ? "name"
          : "failed";
    return { error, created: null, ...body };
  }
  revalidatePath("/admin/teams");
  return { error: null, created: body.name, name: "", slug: "", owner_steam_id: "" };
}

/** Deletes a team (not undone), after the page's confirmation. Says how it went in the page's
 * address: `deleted=1`, or `delete=failed`. */
export async function deleteTeamAsAdmin(formData: FormData): Promise<void> {
  const slug = String(formData.get("slug") ?? "");
  if (!/^[a-z0-9-]{3,32}$/.test(slug)) redirect("/admin/teams?delete=failed");
  const result = await apiSend(`/admin/teams/${slug}`, "DELETE");
  revalidatePath("/admin/teams");
  if (result.ok) revalidatePath("/", "layout");
  redirect(result.ok ? "/admin/teams?deleted=1" : "/admin/teams?delete=failed");
}
