import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "@/proxy";

const request = (path: string, cookie?: string) =>
  new NextRequest(new URL(path, "http://localhost:3000"), {
    headers: cookie ? { cookie } : {},
  });

describe("proxy", () => {
  it("only runs on the signed-in areas", () => {
    expect(config.matcher).toEqual([
      "/account/:path*",
      "/admin/:path*",
      "/checkout/:path*",
    ]);
  });

  it.each(["/account", "/admin", "/account/orders?page=2"])(
    "redirects %s to sign in when there is no session cookie",
    (path) => {
      const response = proxy(request(path));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        `http://localhost:3000/sign-in?next=${encodeURIComponent(path)}`,
      );
    },
  );

  it.each([
    "better-auth.session_token=abc",
    "__Secure-better-auth.session_token=abc",
  ])("lets %s through to the page's own check", (cookie) => {
    const response = proxy(request("/admin", cookie));
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});
