// The one data-access layer for authentication. Pages, layouts, server
// actions and route handlers read the session through these helpers and never
// call `auth.api.getSession` themselves.
//
// Nothing here is cached with `use cache`: every request checks the `session`
// table, so signing out or changing a role takes effect on the next request.
// Callers must sit inside a <Suspense> boundary, because reading request
// headers cannot be part of a prerendered shell.

import "server-only";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { auth, roles, type Role } from "@/lib/auth";
import { signInHref } from "@/lib/redirects";

/** What the UI may know about the signed-in user. Never the raw session. */
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  createdAt: Date;
};

const toRole = (value: unknown): Role =>
  roles.includes(value as Role) ? (value as Role) : "customer";

/** The current user, or `null` when signed out. One lookup per request. */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;

  const { id, name, email, role, createdAt } = session.user;
  return { id, name, email, role: toRole(role), createdAt };
});

/** The signed-in user; anyone else is sent to sign in and back to `next`. */
export async function requireUser(next: string): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect(signInHref(next));
  return user;
}

/**
 * A signed-in admin. Signed-out visitors go to sign in; signed-in customers
 * get a 404 so the admin area does not advertise itself.
 *
 * Call this first in every admin page, server action and route handler —
 * a check in a layout or in the UI does not protect anything.
 */
export async function requireAdmin(next: string): Promise<SessionUser> {
  const user = await requireUser(next);
  if (user.role !== "admin") notFound();
  return user;
}
