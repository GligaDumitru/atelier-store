import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { SignOutButton } from "@/components/sign-out-button";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Your account — Atelier Store",
  robots: { index: false, follow: false },
};

const memberSince = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(
    date,
  );

async function AccountDetails() {
  // Every page under /account calls this itself; layouts don't re-run on
  // client navigation, and src/proxy.ts only checks that a cookie exists.
  const user = await requireUser("/account");

  return (
    <div className="flex flex-col gap-8">
      <dl className="rule-strong grid gap-x-8 gap-y-4 pt-4 text-sm sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted">Name</dt>
        <dd>{user.name}</dd>
        <dt className="text-muted">Email</dt>
        <dd>{user.email}</dd>
        <dt className="text-muted">Member since</dt>
        <dd>{memberSince(user.createdAt)}</dd>
      </dl>

      <div className="flex flex-wrap gap-3">
        <SignOutButton />
        {user.role === "admin" && (
          <Link href="/admin" className="btn btn-primary">
            Admin
          </Link>
        )}
      </div>
    </div>
  );
}

export default function AccountPage() {
  return (
    <PageShell title="Your account" eyebrow="Account">
      <div className="max-w-2xl">
        <Suspense fallback={<ShellSkeleton />}>
          <AccountDetails />
        </Suspense>
      </div>
    </PageShell>
  );
}
