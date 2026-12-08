import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { safeNext } from "@/lib/redirects";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Sign in — Atelier Store",
  description: "Sign in to your Atelier account.",
  robots: { index: false, follow: false },
};

/** Reads the session and `?next=`, so it streams in behind the shell. */
async function SignInForm({
  searchParams,
}: {
  searchParams: PageProps<"/sign-in">["searchParams"];
}) {
  const { next: rawNext } = await searchParams;
  const next = safeNext(Array.isArray(rawNext) ? rawNext[0] : rawNext);

  // Already signed in: nothing to do here.
  if (await getCurrentUser()) redirect(next);

  return <AuthForm mode="sign-in" next={next} />;
}

export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <PageShell title="Sign in" eyebrow="Welcome back" narrow>
      <Suspense fallback={<ShellSkeleton rows={3} />}>
        <SignInForm searchParams={searchParams} />
      </Suspense>
    </PageShell>
  );
}
