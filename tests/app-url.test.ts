import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAppUrl } from "@/lib/app-url";

// src/lib/auth.ts builds a Drizzle adapter at import; no query runs here.
vi.mock("@/db", () => ({ db: {} }));

const branchUrl = "atelier-store-git-feature-x-team.vercel.app";

/** Clears every input of the address rule, then sets the ones given. */
function setAddressEnv(env: Record<string, string>) {
  for (const name of [
    "BETTER_AUTH_URL",
    "NEXT_PUBLIC_APP_URL",
    "VERCEL_ENV",
    "VERCEL_BRANCH_URL",
  ]) {
    vi.stubEnv(name, env[name] ?? "");
  }
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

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

describe("appOrigin (Stripe redirects and structured data)", () => {
  it("uses the preview's branch address when nothing is set (covers: AC-4, AC-5)", async () => {
    setAddressEnv({ VERCEL_ENV: "preview", VERCEL_BRANCH_URL: branchUrl });
    const { appOrigin } = await import("@/lib/origin");

    expect(appOrigin()).toBe(`https://${branchUrl}`);
  });

  it("keeps only the origin of an explicit address (covers: AC-4)", async () => {
    setAddressEnv({
      BETTER_AUTH_URL: "https://atelier-store.gligadumitru.com/some/path",
    });
    const { appOrigin } = await import("@/lib/origin");

    expect(appOrigin()).toBe("https://atelier-store.gligadumitru.com");
  });

  it("throws on production with nothing set, never falling back to vercel.app (covers: AC-5)", async () => {
    setAddressEnv({ VERCEL_ENV: "production", VERCEL_BRANCH_URL: branchUrl });
    const { appOrigin } = await import("@/lib/origin");

    expect(() => appOrigin()).toThrow(
      "BETTER_AUTH_URL or NEXT_PUBLIC_APP_URL must be set",
    );
  });
});

describe("auth startup", () => {
  it("refuses to start on production with no address set (covers: AC-5)", async () => {
    setAddressEnv({ VERCEL_ENV: "production", VERCEL_BRANCH_URL: branchUrl });

    await expect(import("@/lib/auth")).rejects.toThrow(
      "BETTER_AUTH_URL (or NEXT_PUBLIC_APP_URL) is not set",
    );
  });

  it("refuses to start on a preview without a branch address (covers: AC-5)", async () => {
    setAddressEnv({ VERCEL_ENV: "preview" });

    await expect(import("@/lib/auth")).rejects.toThrow("is not set");
  });

  it("refuses a plain http address outside loopback in production", async () => {
    setAddressEnv({ BETTER_AUTH_URL: "http://atelier-store.gligadumitru.com" });
    vi.stubEnv("NODE_ENV", "production");

    await expect(import("@/lib/auth")).rejects.toThrow(/must be https:\/\//);
  });

  it("pins the auth origin to the preview's branch address (covers: AC-4, AC-5)", async () => {
    setAddressEnv({ VERCEL_ENV: "preview", VERCEL_BRANCH_URL: branchUrl });
    const { auth } = await import("@/lib/auth");

    expect(auth.options.baseURL).toBe(`https://${branchUrl}`);
    expect(auth.options.trustedOrigins).toEqual([`https://${branchUrl}`]);
  });

  it("trusts only the configured custom domain on production (covers: AC-4)", async () => {
    setAddressEnv({
      BETTER_AUTH_URL: "https://atelier-store.gligadumitru.com",
      NEXT_PUBLIC_APP_URL: "https://atelier-store.gligadumitru.com",
      VERCEL_ENV: "production",
      VERCEL_BRANCH_URL: branchUrl,
    });
    const { auth } = await import("@/lib/auth");

    expect(auth.options.trustedOrigins).toEqual([
      "https://atelier-store.gligadumitru.com",
    ]);
  });
});

describe("auth logger", () => {
  it("sends Better Auth's messages through the allowlist logger, never the raw error", async () => {
    setAddressEnv({
      BETTER_AUTH_URL: "https://atelier-store.gligadumitru.com",
    });
    const writes: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      writes.push(args.map(String).join(" "));
    });
    const { auth } = await import("@/lib/auth");
    const token = "PsSwCWTdN6ndOCCd3fL0o8slP5Ev6nJF";

    auth.options.logger?.log?.(
      "error",
      "INTERNAL_SERVER_ERROR",
      new Error(`Failed query: select 1\nparams: ${token}`),
    );
    await vi.dynamicImportSettled();

    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('"event":"auth.error"');
    expect(writes[0]).not.toContain(token);
    vi.restoreAllMocks();
  });
});
