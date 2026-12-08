import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";
import { PageShell, ShellSkeleton } from "@/components/page-shell";
import { safeNext } from "@/lib/redirects";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = {
  title: "Create account — Atelier Store",
  description: "Create an Atelier account.",
  robots: { index: false, follow: false },
};

/** Reads the session and `?next=`, so it streams in behind the shell. */
async function SignUpForm({
  searchParams,
}: {
  searchParams: PageProps<"/sign-up">["searchParams"];
}) {
  const { next: rawNext } = await searchParams;
  const next = safeNext(Array.isArray(rawNext) ? rawNext[0] : rawNext);

  // Already signed in: nothing to do here.
  if (await getCurrentUser()) redirect(next);

  return <AuthForm mode="sign-up" next={next} />;
}

export default function SignUpPage({ searchParams }: PageProps<"/sign-up">) {
  return (
    <PageShell title="Create account" eyebrow="Join the Atelier" narrow>
      <Suspense fallback={<ShellSkeleton rows={4} />}>
        <SignUpForm searchParams={searchParams} />
      </Suspense>
    </PageShell>
  );
}
