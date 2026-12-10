"use client";

import Link from "next/link";
import { useState, type SubmitEvent } from "react";
import { authClient } from "@/lib/auth-client";
import { DEFAULT_AFTER_SIGN_IN } from "@/lib/redirects";

type Mode = "sign-in" | "sign-up";

/** Mirrors `minPasswordLength` / `maxPasswordLength` in src/lib/auth.ts. */
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 128;

/**
 * Sign-in and sign-up both post to /api/auth/* from the browser on purpose:
 * that route is where Better Auth applies rate limiting and origin checks.
 * Calling `auth.api.*` from a server action would bypass both.
 */
export function AuthForm({ mode, next }: { mode: Mode; next: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSignUp = mode === "sign-up";

  const onSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const name = String(form.get("name") ?? "").trim();

    setPending(true);
    setError(null);

    const { error } = isSignUp
      ? await authClient.signUp.email({ name, email, password })
      : await authClient.signIn.email({ email, password });

    if (error) {
      setPending(false);
      setError(toMessage(mode, error));
      return;
    }

    // The session cookie is set. Load `next` as a full page, not a client
    // navigation: in production <Link> prefetches pages (the header's Account
    // link on every page), so the router may hold `/account` as "redirect to
    // sign in" from before this sign in. router.refresh() clears the cache
    // for the current route only, so a client navigation would replay that
    // redirect and loop between /account and /sign-in. A full load drops the
    // whole client cache. `next` is already a same-site path (safeNext).
    window.location.assign(next);
  };

  const otherHref = `${isSignUp ? "/sign-in" : "/sign-up"}${
    next === DEFAULT_AFTER_SIGN_IN ? "" : `?next=${encodeURIComponent(next)}`
  }`;

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-6">
      {isSignUp && (
        <div className="field">
          <label htmlFor="name" className="field__label">
            Name
          </label>
          <input
            id="name"
            name="name"
            type="text"
            required
            maxLength={100}
            autoComplete="name"
            className="field__input"
          />
        </div>
      )}

      <div className="field">
        <label htmlFor="email" className="field__label">
          Email
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          spellCheck={false}
          className="field__input"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "auth-error" : undefined}
        />
      </div>

      <div className="field">
        <label htmlFor="password" className="field__label">
          Password
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          minLength={isSignUp ? MIN_PASSWORD : undefined}
          maxLength={MAX_PASSWORD}
          autoComplete={isSignUp ? "new-password" : "current-password"}
          className="field__input"
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [isSignUp && "password-hint", error && "auth-error"]
              .filter(Boolean)
              .join(" ") || undefined
          }
        />
        {isSignUp && (
          <p id="password-hint" className="field__hint">
            At least {MIN_PASSWORD} characters.
          </p>
        )}
      </div>

      <p
        id="auth-error"
        role="alert"
        className="min-h-5 text-sm text-danger empty:min-h-0"
      >
        {error}
      </p>

      <button
        type="submit"
        className="btn btn-primary btn-block"
        disabled={pending}
        aria-disabled={pending || undefined}
      >
        {submitLabel(isSignUp, pending)}
      </button>

      <p className="text-sm text-muted">
        {isSignUp ? "Already have an account? " : "New to the Atelier? "}
        <Link href={otherHref} className="link text-ink">
          {isSignUp ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </form>
  );
}

function submitLabel(isSignUp: boolean, pending: boolean): string {
  if (isSignUp) return pending ? "Creating account…" : "Create account";
  return pending ? "Signing in…" : "Sign in";
}

function toMessage(
  mode: Mode,
  error: { status?: number; code?: string; message?: string },
): string {
  if (error.status === 429) {
    return "Too many attempts. Wait a minute and try again.";
  }
  if (mode === "sign-in") {
    // One message for unknown email and wrong password alike.
    return "Email or password is incorrect.";
  }
  if (error.code === "PASSWORD_TOO_SHORT") {
    return `Use at least ${MIN_PASSWORD} characters for your password.`;
  }
  if (error.code === "PASSWORD_TOO_LONG") {
    return `Use at most ${MAX_PASSWORD} characters for your password.`;
  }
  return error.message ?? "We couldn't create your account. Try again.";
}
