import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { AdminNav } from "@/components/admin/admin-nav";
import { getCurrentUser } from "@/lib/session";

/**
 * The admin layout's body: the admin nav beside the page, for admins only.
 *
 * It hides chrome; it is not the security boundary. Every admin page and
 * server action calls `requireAdmin` itself. So this never redirects: a
 * signed-out visitor (only possible with an expired or forged cookie, since
 * `src/proxy.ts` redirects the rest) gets the bare page, whose own
 * `requireAdmin("<its path>")` sends them to sign in and back to that page.
 * Signed-in customers get a 404 with no admin links.
 */
export async function AdminFrame({ children }: { children: ReactNode }) {
  // React `cache` makes this and the page's own check one session lookup.
  const user = await getCurrentUser();
  if (!user) return children;
  if (user.role !== "admin") notFound();

  return (
    <div className="grid gap-8 lg:grid-cols-[10rem_1fr] lg:gap-12">
      <AdminNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
