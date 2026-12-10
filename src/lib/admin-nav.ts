// The admin area's sections, in nav order. Pure data so tests can check that
// every entry has a page (tests/admin-guards.test.ts).

export type AdminSection = { href: string; label: string; description: string };

export const adminSections: AdminSection[] = [
  {
    href: "/admin",
    label: "Overview",
    description: "Shortcuts and catalogue cache.",
  },
  {
    href: "/admin/products",
    label: "Products",
    description: "Create and edit products.",
  },
  {
    href: "/admin/stock",
    label: "Stock",
    description: "Check and update stock levels.",
  },
  {
    href: "/admin/categories",
    label: "Categories",
    description: "Manage departments and categories.",
  },
  {
    href: "/admin/orders",
    label: "Orders",
    description: "Browse customer orders.",
  },
];

/** Whether `href` is the section for `pathname`; "/admin" only matches itself. */
export const isActiveSection = (href: string, pathname: string) =>
  href === "/admin"
    ? pathname === "/admin"
    : pathname === href || pathname.startsWith(`${href}/`);
