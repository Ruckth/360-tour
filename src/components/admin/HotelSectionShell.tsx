import type { ReactNode } from "react";
import { ADMIN_HOTEL_PAGES } from "@/components/admin/admin-routes";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { usePathname } from "@/platform/navigation";

/** Sub-page navigation for Hotel whenever the sidebar does not already list Hotel pages. */
export function HotelSectionShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border xl:group-has-[[data-hotel-pages]]/sidebar-wrapper:hidden">
        <div className="mx-auto flex w-full max-w-7xl px-4 sm:px-6">
          <nav aria-label="Hotel pages" className="min-w-0 w-full">
            <ul className="flex max-w-full flex-wrap gap-x-6">
              {ADMIN_HOTEL_PAGES.map(({ id, href, label }) => {
                const current = href === "/admin/hotel"
                  ? pathname === "/admin/hotel" || pathname === "/admin/hotel/"
                  : pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <li key={id} className="shrink-0">
                    <Link
                      href={href}
                      aria-current={current ? "page" : undefined}
                      className={cn(
                        "inline-flex min-h-11 min-w-11 items-center justify-center whitespace-nowrap border-b-2 px-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        current
                          ? "border-foreground text-foreground"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
