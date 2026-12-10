import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdmin = vi.hoisted(() => vi.fn());
const updateTag = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
const changeStock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({ requireAdmin }));
vi.mock("next/cache", () => ({ updateTag, refresh }));
vi.mock("@/lib/admin", () => ({ changeStock }));

const { changeStockAction } = await import("@/app/admin/stock/actions");

const form = (fields: Record<string, string | undefined>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined) data.set(name, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  requireAdmin.mockResolvedValue({ id: "admin-1", role: "admin" });
});

describe("changeStockAction", () => {
  it("sets stock against the expected quantity and logs the admin and note", async () => {
    changeStock.mockResolvedValue({
      ok: true,
      slug: "tote",
      quantity: 40,
      changed: true,
    });
    const state = await changeStockAction(
      {},
      form({
        id: "42",
        mode: "set",
        amount: "40",
        expected: "12",
        note: "Count",
      }),
    );
    expect(changeStock).toHaveBeenCalledWith(
      42,
      { mode: "set", quantity: 40, expected: 12 },
      { userId: "admin-1", note: "Count" },
    );
    expect(state).toMatchObject({ ok: true, message: "Stock is now 40." });
    expect(updateTag).toHaveBeenCalledWith("products");
    expect(updateTag).toHaveBeenCalledWith("product:tote");
    expect(refresh).toHaveBeenCalled();
  });

  it("adjusts relative to current stock", async () => {
    changeStock.mockResolvedValue({
      ok: true,
      slug: "tote",
      quantity: 22,
      changed: true,
    });
    await changeStockAction(
      {},
      form({ id: "42", mode: "adjust", amount: "+10" }),
    );
    expect(changeStock).toHaveBeenCalledWith(
      42,
      { mode: "adjust", delta: 10 },
      { userId: "admin-1", note: null },
    );
  });

  it("keeps the admin's count when a checkout changed stock meanwhile, and refreshes", async () => {
    changeStock.mockResolvedValue({ ok: false, reason: "stale", current: 9 });
    const state = await changeStockAction(
      {},
      form({ id: "42", mode: "set", amount: "40", expected: "12" }),
    );
    expect(state.values).toEqual({ mode: "set", amount: "40", note: "" });
    expect(state.message).toMatch(/changed to 9/);
    expect(state).not.toHaveProperty("quantity");
    expect(refresh).toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("says nothing changed when stock already had that number", async () => {
    changeStock.mockResolvedValue({
      ok: true,
      slug: "tote",
      quantity: 7,
      changed: false,
    });
    const state = await changeStockAction(
      {},
      form({ id: "42", mode: "set", amount: "7", expected: "7" }),
    );
    expect(state).toMatchObject({
      ok: true,
      message: "Stock is already 7. Nothing changed.",
    });
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("refuses an adjustment that would go below zero, keeping the input", async () => {
    changeStock.mockResolvedValue({
      ok: false,
      reason: "out-of-range",
      current: 3,
    });
    const state = await changeStockAction(
      {},
      form({ id: "42", mode: "adjust", amount: "-5" }),
    );
    expect(state.errors?.amount).toMatch(/below 0/);
    expect(state.values).toMatchObject({ mode: "adjust", amount: "-5" });
    expect(refresh).toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it.each([
    { id: "abc", mode: "adjust", amount: "+1" },
    { id: "42", mode: "adjust", amount: "0" },
    { id: "42", mode: "set", amount: "-3", expected: "1" },
    { id: "42", mode: "set", amount: "3" },
    { id: "42", mode: "zero-everything", amount: "1" },
  ])("rejects %j without writing", async (fields) => {
    await changeStockAction({}, form(fields));
    expect(changeStock).not.toHaveBeenCalled();
  });

  it("answers inline when the database fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    changeStock.mockRejectedValue(new Error("db down"));
    const state = await changeStockAction(
      {},
      form({ id: "42", mode: "adjust", amount: "+1" }),
    );
    expect(state.message).toMatch(/Nothing was saved/);
  });

  it.each([
    ["/admin/products/42", "/admin/products/42"],
    ["/admin/stock", "/admin/stock"],
    ["https://evil.example", "/admin/stock"],
    ["/admin/products/42/../../account", "/admin/stock"],
    ["", "/admin/stock"],
  ])(
    "sends a signed-out admin back to an allowed page (%j)",
    async (from, expected) => {
      requireAdmin.mockRejectedValue(new Error("REDIRECT"));
      await expect(
        changeStockAction(
          {},
          form({ id: "42", mode: "adjust", amount: "+1", from }),
        ),
      ).rejects.toThrow("REDIRECT");
      expect(requireAdmin).toHaveBeenCalledWith(expected);
      expect(changeStock).not.toHaveBeenCalled();
    },
  );
});
