// Structural guard for the admin area: every page, layout, route handler and
// server action under src/app/admin must stop a non-admin before doing any
// work. New files are picked up automatically, so a page or action that
// forgets `requireAdmin` fails here rather than in production.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminNav } from "@/components/admin/admin-nav";
import { adminSections, isActiveSection } from "@/lib/admin-nav";

const requireAdmin = vi.hoisted(() => vi.fn());
const requireUser = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn());
const sideEffect = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({ requireAdmin, requireUser, getCurrentUser }));

// Any database access before the role check would hit these and fail loudly.
vi.mock("@/db", () => ({
  db: new Proxy(
    {},
    {
      get() {
        sideEffect("db");
        throw new Error("database touched before the admin check");
      },
    },
  ),
}));
vi.mock("@/db/tx", () => ({
  withTransaction: () => {
    sideEffect("tx");
    throw new Error("transaction opened before the admin check");
  },
}));
vi.mock("next/cache", () => ({
  updateTag: () => sideEffect("updateTag"),
  revalidateTag: () => sideEffect("revalidateTag"),
  revalidatePath: () => sideEffect("revalidatePath"),
  refresh: () => sideEffect("refresh"),
  cacheLife: () => {},
  cacheTag: () => {},
}));

class NotFound extends Error {}

const ADMIN_DIR = join(process.cwd(), "src", "app", "admin");

function filesNamed(dir: string, names: string[]): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesNamed(path, names);
    return names.includes(entry.name) ? [path] : [];
  });
}

/** `/admin/products/[id]` for `src/app/admin/products/[id]/page.tsx`. */
const routeOf = (file: string) => {
  const dir = relative(ADMIN_DIR, file).split(sep).slice(0, -1);
  return ["/admin", ...dir].join("/");
};

const pages = filesNamed(ADMIN_DIR, ["page.tsx"]);
const layouts = filesNamed(ADMIN_DIR, ["layout.tsx"]);
const routes = filesNamed(ADMIN_DIR, ["route.ts"]);
const actionModules = filesNamed(ADMIN_DIR, ["actions.ts"]);
const named = (files: string[]) =>
  files.map((file) => [relative(process.cwd(), file), file]);

const props = {
  params: Promise.resolve({ id: "1" }),
  searchParams: Promise.resolve({}),
};

/**
 * Walks a server component tree the way React would, calling function
 * components (awaiting async ones) and descending into children, so a guard
 * behind a page's own <Suspense> is still reached. It stops at the first
 * throw, which for a non-admin must be the role check.
 */
async function renderServer(
  component: (props: object) => unknown,
  props: object,
): Promise<void> {
  const visit = async (node: unknown): Promise<void> => {
    if (Array.isArray(node)) {
      for (const child of node) await visit(child);
      return;
    }
    if (!isValidElement(node)) return;
    const { type, props: elementProps } = node as {
      type: unknown;
      props: { children?: unknown };
    };
    if (typeof type === "function") {
      await visit(await type(elementProps));
      return;
    }
    await visit(elementProps.children);
  };
  await visit(await component(props));
}

/** Whether an element tree contains the admin nav component. */
function hasAdminNav(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasAdminNav);
  if (!isValidElement(node)) return false;
  const { type, props: elementProps } = node as {
    type: unknown;
    props: { children?: unknown };
  };
  return type === AdminNav || hasAdminNav(elementProps.children);
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const guard of [requireAdmin, requireUser]) {
    guard.mockImplementation(() => {
      throw new NotFound();
    });
  }
  getCurrentUser.mockResolvedValue(null);
});

describe("admin pages", () => {
  it("finds the admin pages", () => {
    expect(pages.length).toBeGreaterThan(0);
  });

  it.each(pages.map((file) => [routeOf(file), file]))(
    "%s checks the admin role for its own path",
    async (route, file) => {
      const source = readFileSync(file, "utf8");
      // Dynamic segments build the path at runtime; static ones name it.
      if (!route.includes("[")) {
        expect(source).toContain(`requireAdmin("${route}")`);
      }

      const { default: Page } = await import(file);
      await expect(renderServer(Page, props)).rejects.toBeInstanceOf(NotFound);
      expect(requireAdmin).toHaveBeenCalled();
      expect(sideEffect).not.toHaveBeenCalled();
    },
  );

  it.each(named(layouts))(
    "%s leaves the admin nav to AdminFrame",
    (_, file) => {
      const source = readFileSync(file, "utf8");
      expect(source).toContain("<AdminFrame>");
      expect(source).not.toContain("<AdminNav");
    },
  );

  it.each(named(routes))(
    "route handler %s checks the admin role",
    (_, file) => {
      expect(readFileSync(file, "utf8")).toContain("requireAdmin(");
    },
  );
});

describe("admin server actions", () => {
  it("finds the admin action modules", () => {
    expect(actionModules.length).toBeGreaterThan(0);
  });

  it.each(named(actionModules))(
    "every action in %s refuses a non-admin first",
    async (_, file) => {
      const actions = Object.entries(await import(file)).filter(
        (entry): entry is [string, (...args: unknown[]) => Promise<unknown>] =>
          typeof entry[1] === "function",
      );
      expect(actions.length).toBeGreaterThan(0);

      for (const [name, action] of actions) {
        requireAdmin.mockClear();
        const formData = new FormData();
        formData.set("id", "1");
        await expect(action({}, formData), name).rejects.toBeInstanceOf(
          NotFound,
        );
        expect(requireAdmin, name).toHaveBeenCalled();
        expect(sideEffect, name).not.toHaveBeenCalled();
      }
    },
  );
});

describe("AdminFrame", () => {
  const user = (role: string) => ({
    id: "u1",
    name: "U",
    email: "u@example.test",
    role,
  });
  const frame = async () => {
    const { AdminFrame } = await import("@/components/admin/admin-frame");
    return AdminFrame({ children: "page" });
  };

  it("shows the nav to admins", async () => {
    getCurrentUser.mockResolvedValue(user("admin"));
    expect(hasAdminNav(await frame())).toBe(true);
  });

  it("404s signed-in customers without rendering the nav", async () => {
    getCurrentUser.mockResolvedValue(user("customer"));
    await expect(frame()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("hands signed-out visitors the bare page, so its own guard redirects", async () => {
    getCurrentUser.mockResolvedValue(null);
    expect(await frame()).toBe("page");
  });
});

describe("admin nav", () => {
  it("links only to sections that have a page", () => {
    const pageRoutes = pages.map(routeOf);
    for (const section of adminSections) {
      expect(pageRoutes).toContain(section.href);
    }
  });

  it("marks the current section", () => {
    expect(isActiveSection("/admin", "/admin")).toBe(true);
    expect(isActiveSection("/admin", "/admin/products")).toBe(false);
    expect(isActiveSection("/admin/products", "/admin/products/12")).toBe(true);
    expect(isActiveSection("/admin/products", "/admin/products-archive")).toBe(
      false,
    );
  });
});
