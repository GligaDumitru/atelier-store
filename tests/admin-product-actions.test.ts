import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdmin = vi.hoisted(() => vi.fn());
const updateTag = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
);
const admin = vi.hoisted(() => ({
  createProduct: vi.fn(),
  updateProduct: vi.fn(),
  setStock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireAdmin }));
vi.mock("next/cache", () => ({ updateTag }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/admin", () => admin);

const { createProductAction, updateProductAction, updateStockAction } = await import(
  "@/app/admin/products/actions"
);

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

const product = {
  name: "Tote",
  slug: "tote",
  price: "120",
  categoryId: "3",
  description: "A tote.",
  details: "",
  sizes: "",
  tag: "",
  imageSrc: "https://images.unsplash.com/photo-1",
  imageAlt: "A tote",
  imageWidth: "1400",
  imageHeight: "1754",
};
const VERSION = "2026-12-09T10:00:00.123Z";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdmin.mockResolvedValue({ id: "a1", role: "admin" });
});

describe("createProductAction", () => {
  it("returns field errors and writes nothing for invalid input", async () => {
    const state = await createProductAction({}, form({ ...product, price: "free", slug: "" }));
    expect(state.errors).toMatchObject({ price: expect.any(String), slug: expect.any(String) });
    expect(state.values?.price).toBe("free");
    expect(admin.createProduct).not.toHaveBeenCalled();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("creates with server-computed cents, invalidates the catalogue and redirects", async () => {
    admin.createProduct.mockResolvedValue({ ok: true, id: 42, slug: "tote" });
    await expect(createProductAction({}, form(product))).rejects.toThrow(
      "REDIRECT /admin/products/42?created=1",
    );
    expect(admin.createProduct).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "tote", priceCents: 12000, categoryId: 3 }),
    );
    expect(updateTag).toHaveBeenCalledWith("products");
    expect(updateTag).toHaveBeenCalledWith("product:tote");
  });

  it("reports a taken slug on the slug field", async () => {
    admin.createProduct.mockResolvedValue({ ok: false, reason: "slug-taken" });
    const state = await createProductAction({}, form(product));
    expect(state.errors?.slug).toMatch(/already uses/);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("reports a department (not a category) on the category field", async () => {
    admin.createProduct.mockResolvedValue({ ok: false, reason: "category" });
    const state = await createProductAction({}, form(product));
    expect(state.errors?.categoryId).toBeTruthy();
  });

  it("answers inline when the database fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    admin.createProduct.mockRejectedValue(new Error("db down"));
    const state = await createProductAction({}, form(product));
    expect(state.message).toMatch(/Nothing was saved/);
    expect(state.values?.name).toBe("Tote");
  });
});

describe("updateProductAction", () => {
  const edit = (fields: Record<string, string> = {}) =>
    form({ ...product, id: "42", version: VERSION, ...fields });

  it("saves against the submitted version and never sends a slug", async () => {
    admin.updateProduct.mockResolvedValue({ ok: true, slug: "tote", version: "v2" });
    const state = await updateProductAction({}, edit({ slug: "renamed" }));
    expect(admin.updateProduct).toHaveBeenCalledWith(
      42,
      VERSION,
      expect.objectContaining({ priceCents: 12000, slug: "" }),
    );
    expect(state).toMatchObject({ ok: true, version: "v2" });
    expect(updateTag).toHaveBeenCalledWith("product:tote");
  });

  it.each([
    ["a malformed id", { id: "1;drop" }],
    ["a missing id", { id: "" }],
    ["a malformed version", { version: "yesterday" }],
  ])("refuses %s without writing", async (_, fields) => {
    const state = await updateProductAction({}, edit(fields));
    expect(state.message).toMatch(/Reload/);
    expect(admin.updateProduct).not.toHaveBeenCalled();
  });

  it("refuses a stale edit and keeps what was typed", async () => {
    admin.updateProduct.mockResolvedValue({ ok: false, reason: "stale" });
    const state = await updateProductAction({}, edit({ name: "My edit" }));
    expect(state.ok).toBeUndefined();
    expect(state.message).toMatch(/Someone saved/);
    expect(state.values?.name).toBe("My edit");
    expect(updateTag).not.toHaveBeenCalled();
  });
});

describe("updateStockAction", () => {
  it("sets stock only against the expected quantity", async () => {
    admin.setStock.mockResolvedValue({ ok: true, slug: "tote", quantity: 40 });
    const state = await updateStockAction({}, form({ id: "42", quantity: "40", expected: "12" }));
    expect(admin.setStock).toHaveBeenCalledWith(42, 40, 12);
    expect(state).toMatchObject({ ok: true, quantity: 40 });
    expect(updateTag).toHaveBeenCalledWith("product:tote");
  });

  it("reports the current quantity when checkout changed it meanwhile", async () => {
    admin.setStock.mockResolvedValue({ ok: false, reason: "stale", current: 9 });
    const state = await updateStockAction({}, form({ id: "42", quantity: "40", expected: "12" }));
    expect(state).toMatchObject({ quantity: 9 });
    expect(state.message).toMatch(/changed to 9/);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it.each([
    { id: "42", quantity: "-3", expected: "12" },
    { id: "42", quantity: "40", expected: "" },
    { id: "abc", quantity: "40", expected: "12" },
  ])("rejects %j without writing", async (fields) => {
    await updateStockAction({}, form(fields));
    expect(admin.setStock).not.toHaveBeenCalled();
  });
});
