import { describe, expect, it } from "vitest";
import { resolveAppUrl } from "@/lib/app-url";

const branchUrl = "atelier-store-git-feature-x-team.vercel.app";

describe("resolveAppUrl", () => {
  it.each(["production", "preview", "development", undefined])(
    "lets an explicit BETTER_AUTH_URL win (VERCEL_ENV=%s)",
    (VERCEL_ENV) => {
      expect(
        resolveAppUrl({
          BETTER_AUTH_URL: "https://atelier-store.gligadumitru.com",
          NEXT_PUBLIC_APP_URL: "https://other.example",
          VERCEL_ENV,
          VERCEL_BRANCH_URL: branchUrl,
        }),
      ).toBe("https://atelier-store.gligadumitru.com");
    },
  );

  it("falls back to an explicit NEXT_PUBLIC_APP_URL before deriving", () => {
    expect(
      resolveAppUrl({
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
        VERCEL_ENV: "preview",
        VERCEL_BRANCH_URL: branchUrl,
      }),
    ).toBe("http://localhost:3000");
  });

  it("derives the branch address on a preview with nothing set", () => {
    expect(
      resolveAppUrl({ VERCEL_ENV: "preview", VERCEL_BRANCH_URL: branchUrl }),
    ).toBe(`https://${branchUrl}`);
  });

  it("treats empty explicit values as unset", () => {
    expect(
      resolveAppUrl({
        BETTER_AUTH_URL: "",
        NEXT_PUBLIC_APP_URL: "",
        VERCEL_ENV: "preview",
        VERCEL_BRANCH_URL: branchUrl,
      }),
    ).toBe(`https://${branchUrl}`);
  });

  it("gives nothing for a preview without a branch address", () => {
    expect(resolveAppUrl({ VERCEL_ENV: "preview" })).toBeUndefined();
    expect(
      resolveAppUrl({ VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "" }),
    ).toBeUndefined();
  });

  it.each(["production", "development", undefined])(
    "never derives an address outside previews (VERCEL_ENV=%s)",
    (VERCEL_ENV) => {
      expect(
        resolveAppUrl({ VERCEL_ENV, VERCEL_BRANCH_URL: branchUrl }),
      ).toBeUndefined();
    },
  );
});
