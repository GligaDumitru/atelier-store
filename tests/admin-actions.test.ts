import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdmin = vi.hoisted(() => vi.fn());
const updateTag = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({ requireAdmin }));
vi.mock("next/cache", () => ({ updateTag }));

const { refreshCatalogue } = await import("@/app/admin/actions");

beforeEach(() => {
  requireAdmin.mockReset();
  updateTag.mockReset();
});

describe("refreshCatalogue", () => {
  it("does nothing when the caller is not an admin", async () => {
    requireAdmin.mockRejectedValue(new Error("NOT_FOUND"));
    await expect(refreshCatalogue()).rejects.toThrow("NOT_FOUND");
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("invalidates the catalogue for an admin", async () => {
    requireAdmin.mockResolvedValue({ id: "u1", role: "admin" });
    await refreshCatalogue();
    expect(requireAdmin).toHaveBeenCalledWith("/admin");
    expect(updateTag).toHaveBeenCalledWith("products");
    expect(updateTag).toHaveBeenCalledWith("categories");
  });
});
