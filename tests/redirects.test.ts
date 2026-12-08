import { describe, expect, it } from "vitest";
import { DEFAULT_AFTER_SIGN_IN, safeNext, signInHref } from "@/lib/redirects";

describe("safeNext", () => {
  it.each([
    "/account",
    "/account/orders?page=2",
    "/search?q=leather%20bag",
    "/admin",
  ])("keeps same-site path %s", (path) => {
    expect(safeNext(path)).toBe(path);
  });

  it.each([
    [undefined],
    [null],
    [""],
    ["account"],
    ["//evil.example"],
    ["/\\evil.example"],
    ["https://evil.example"],
    ["javascript:alert(1)"],
    ["/\t/evil.example"],
    ["/\n/evil.example"],
  ])("falls back for %j", (value) => {
    expect(safeNext(value)).toBe(DEFAULT_AFTER_SIGN_IN);
  });
});

describe("signInHref", () => {
  it("encodes the return path", () => {
    expect(signInHref("/account?tab=a&b=c")).toBe(
      "/sign-in?next=%2Faccount%3Ftab%3Da%26b%3Dc",
    );
  });
});
