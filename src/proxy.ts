import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";
import { signInHref } from "@/lib/redirects";

/**
 * Optimistic gate for signed-in areas: no session cookie, straight to sign in,
 * before any of the page is sent. It only checks that a cookie *exists* — a
 * forged or expired one passes — so it is a UX shortcut, not security. The
 * real checks are `requireUser` / `requireAdmin` in src/lib/session.ts.
 */
export function proxy(request: NextRequest) {
  if (getSessionCookie(request)) return NextResponse.next();

  const { pathname, search } = request.nextUrl;
  return NextResponse.redirect(
    new URL(signInHref(`${pathname}${search}`), request.url),
  );
}

export const config = {
  matcher: ["/account/:path*", "/admin/:path*", "/checkout/:path*"],
};
