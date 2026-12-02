// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getMe } from "@/lib/api";

/**
 * The admin's gate, above its pages' loading skeletons: a visitor goes home and a player who is
 * not an admin gets the 404, before any skeleton is sent, so the area never says it exists. The
 * pages check again; `getMe` is read once per request.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  if (!me) redirect("/");
  if (!me.admin) notFound();
  return children;
}
