import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OrderList } from "@/components/order-list";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { SignOutButton } from "@/components/sign-out-button";
import { listOrdersForUser } from "@/lib/orders";
import { RECENT_ORDERS } from "@/lib/orders-core";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Your account — Atelier Store",
  robots: { index: false, follow: false },
};

const memberSince = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(
    date,
  );

async function RecentOrders({ userId }: { userId: string }) {
  const { orders, hasMore } = await listOrdersForUser(userId, {
    pageSize: RECENT_ORDERS,
  });

  return (
    <section aria-labelledby="orders-title" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="orders-title" className="heading-caps">
          Recent orders
        </h2>
        {orders.length > 0 && (
          <Link
            href="/account/orders"
            className="link-nav text-sm underline underline-offset-4"
          >
            {hasMore ? "View all orders" : "Order history"}
          </Link>
        )}
      </div>
      <OrderList orders={orders} caption="Your most recent orders" />
    </section>
  );
}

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

      <RecentOrders userId={user.id} />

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
