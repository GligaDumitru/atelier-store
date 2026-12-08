import { beforeEach, describe, expect, it, vi } from "vitest";

// Next's redirect()/notFound() throw to interrupt rendering; mimic that.
const navigation = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
const getSession = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => navigation);
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession } },
  roles: ["customer", "admin"],
}));

const { requireAdmin, requireUser } = await import("@/lib/session");

const sessionFor = (role: unknown) => ({
  session: { id: "s1", token: "secret-token", userId: "u1" },
  user: {
    id: "u1",
    name: "Ada",
    email: "ada@example.com",
    role,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    emailVerified: false,
  },
});

beforeEach(() => {
  getSession.mockReset();
});

describe("requireUser", () => {
  it("sends a signed-out visitor to sign in and back", async () => {
    getSession.mockResolvedValue(null);
    await expect(requireUser("/account?tab=1")).rejects.toThrow(
      "REDIRECT /sign-in?next=%2Faccount%3Ftab%3D1",
    );
  });

  it("returns a narrow user, never the session or token", async () => {
    getSession.mockResolvedValue(sessionFor("customer"));
    const user = await requireUser("/account");
    expect(user).toEqual({
      id: "u1",
      name: "Ada",
      email: "ada@example.com",
      role: "customer",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    expect(JSON.stringify(user)).not.toContain("secret-token");
  });

  it("treats an unknown role as customer", async () => {
    getSession.mockResolvedValue(sessionFor("superuser"));
    expect((await requireUser("/account")).role).toBe("customer");
  });
});

describe("requireAdmin", () => {
  it("sends a signed-out visitor to sign in", async () => {
    getSession.mockResolvedValue(null);
    await expect(requireAdmin("/admin")).rejects.toThrow(
      "REDIRECT /sign-in?next=%2Fadmin",
    );
  });

  it("404s a signed-in customer", async () => {
    getSession.mockResolvedValue(sessionFor("customer"));
    await expect(requireAdmin("/admin")).rejects.toThrow("NOT_FOUND");
  });

  it("admits an admin", async () => {
    getSession.mockResolvedValue(sessionFor("admin"));
    await expect(requireAdmin("/admin")).resolves.toMatchObject({
      role: "admin",
    });
  });
});
