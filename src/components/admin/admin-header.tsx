import type { ReactNode } from "react";

/** Title block for an admin page; the layout supplies the site chrome. */
export function AdminHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 pb-8">
      <p className="eyebrow text-muted uppercase">Admin</p>
      <h1 className="display font-display">{title}</h1>
      {children && (
        <div className="max-w-xl text-sm text-muted">{children}</div>
      )}
    </div>
  );
}
