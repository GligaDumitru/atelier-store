import { beforeEach, describe, expect, it, vi } from "vitest";

// next/navigation's redirect and notFound throw; mimic that so control flow is real.
class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect ${url}`);
  }
}
class NotFound extends Error {}

const mocks = vi.hoisted(() => ({
  user: null as null | { id: string },
  getOrderForUser: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound();
  },
}));
vi.mock("@/lib/session", () => ({
  requireUser: async (next: string) => {
    if (!mocks.user)
      throw new Redirect(`/sign-in?next=${encodeURIComponent(next)}`);
    return mocks.user;
  },
}));
vi.mock("@/lib/orders", () => ({ getOrderForUser: mocks.getOrderForUser }));

const { requireOwnOrder } = await import("@/lib/order-access");

const orderId = "3f2a9c1e-5b7d-4e2a-9c1e-5b7d4e2a9c1e";
const order = { id: orderId, status: "paid" };

beforeEach(() => {
  mocks.user = { id: "user-a" };
  mocks.getOrderForUser.mockReset();
});

describe("requireOwnOrder", () => {
  it("sends a signed-out visitor to sign in and back, without reading orders", async () => {
    mocks.user = null;
    await expect(requireOwnOrder(orderId)).rejects.toMatchObject({
      url: `/sign-in?next=${encodeURIComponent(`/account/orders/${orderId}`)}`,
    });
    expect(mocks.getOrderForUser).not.toHaveBeenCalled();
  });

  it("returns the order when it belongs to the signed-in customer", async () => {
    mocks.getOrderForUser.mockResolvedValue(order);
    await expect(requireOwnOrder(orderId)).resolves.toBe(order);
    expect(mocks.getOrderForUser).toHaveBeenCalledWith("user-a", orderId);
  });

  it("404s another customer's order (the owner-scoped query finds nothing)", async () => {
    mocks.getOrderForUser.mockResolvedValue(null);
    await expect(requireOwnOrder(orderId)).rejects.toBeInstanceOf(NotFound);
    expect(mocks.getOrderForUser).toHaveBeenCalledWith("user-a", orderId);
  });

  it.each(["not-an-id", "", "../admin", `${orderId}' or 1=1`])(
    "404s a malformed id %j without querying",
    async (id) => {
      await expect(requireOwnOrder(id)).rejects.toBeInstanceOf(NotFound);
      expect(mocks.getOrderForUser).not.toHaveBeenCalled();
    },
  );
});
