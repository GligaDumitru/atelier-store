"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { adminSections, isActiveSection } from "@/lib/admin-nav";

/**
 * Section links for the admin area. Rendered by the admin layout only after
 * `requireAdmin` passes, so customers never receive it. Hiding links is not
 * the protection: every admin page and action checks the role itself.
 */
export function AdminNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Admin">
      <ul className="flex flex-wrap gap-x-6 gap-y-2 border-b pb-4 lg:flex-col lg:border-b-0 lg:pb-0">
        {adminSections.map((section) => (
          <li key={section.href}>
            <Link
              href={section.href}
              aria-current={
                isActiveSection(section.href, pathname) ? "page" : undefined
              }
              className="link-nav text-sm"
            >
              {section.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
