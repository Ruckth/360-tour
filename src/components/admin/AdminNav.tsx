"use client";

import { Menu, Search, type LucideIcon } from "lucide-react";
import Link from "@/platform/link";
import { usePathname } from "@/platform/navigation";
import { adminTabBarFor } from "@/components/admin/admin-access";
import { adminNavItem, type AdminNavItem } from "@/components/admin/admin-routes";
import { useAdminNav } from "@/components/admin/staff-access";
import { useSidebar } from "@/components/ui/sidebar";
import { useWaitingChatsBadge, type WaitingBadge } from "@/components/admin/waiting-chats";
import { cn } from "@/lib/utils";

/** Asks the sidebar to open with its search field focused (it owns the field and the results). */
export const OPEN_ADMIN_SEARCH = "admin:open-search";
const openSearch = () => window.dispatchEvent(new Event(OPEN_ADMIN_SEARCH));

type TileProps = { icon: LucideIcon; label: string; current?: boolean; className?: string };

const tile = (current: boolean | undefined, className?: string) =>
  cn(
    "flex flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring",
    current
      ? "bg-sidebar-accent text-sidebar-accent-foreground"
      : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
    className,
  );

function TileBody({ icon: Icon, label, fullLabel, badge }: TileProps & { fullLabel?: string; badge?: WaitingBadge | null }) {
  return (
    <>
      <span className="relative">
        <Icon aria-hidden="true" className="size-5" />
        {badge ? <span aria-hidden="true" data-testid="nav-waiting-badge" className="absolute -top-1.5 left-3 min-w-5 rounded-full bg-destructive px-1 text-center text-[11px] font-semibold leading-4 text-white">{badge.text}</span> : null}
      </span>
      <span className="px-0.5 text-center leading-4">
        {label}
        {/* The visible short name stays first in the accessible name (WCAG 2.5.3). */}
        {fullLabel && fullLabel !== label ? <span className="sr-only"> ({fullLabel})</span> : null}
        {badge ? <span className="sr-only">, {badge.label}</span> : null}
      </span>
    </>
  );
}

function SectionTile({ item, current, className }: { item: AdminNavItem; current: boolean; className?: string }) {
  const label = item.shortLabel ?? item.label;
  const waiting = useWaitingChatsBadge();
  return (
    <Link href={item.href} aria-current={current ? "page" : undefined} title={item.label} className={tile(current, className)}>
      <TileBody icon={item.icon} label={label} fullLabel={item.label} badge={item.href === "/admin/chats" ? waiting : null} />
    </Link>
  );
}

/** Tab bar columns: its sections plus Menu. */
const TAB_COLUMNS: Record<number, string> = { 2: "grid-cols-2", 3: "grid-cols-3", 4: "grid-cols-4", 5: "grid-cols-5" };

function ActionTile({ onClick, className, ...body }: TileProps & { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={tile(body.current, className)}>
      <TileBody {...body} />
    </button>
  );
}

/** The rail's tiles: Menu and Search, then every section with its short label. */
export function RailTiles({ onMenu, onSearch }: { onMenu: () => void; onSearch: () => void }) {
  const current = adminNavItem(usePathname())?.href;
  const nav = useAdminNav();
  return (
    <>
      <ActionTile icon={Menu} label="Menu" onClick={onMenu} className="min-h-14 shrink-0" />
      <ActionTile icon={Search} label="Search" onClick={onSearch} className="min-h-14 shrink-0" />
      <div aria-hidden="true" className="mx-2 my-1 h-px shrink-0 bg-sidebar-border" />
      {nav.map((item) => (
        <SectionTile key={item.href} item={item} current={item.href === current} className="min-h-14 shrink-0" />
      ))}
    </>
  );
}

/**
 * iPad navigation (768–1279px): a rail of every section with short labels, always visible.
 * Menu expands it to the full sidebar, with sub-pages, search and the account. The collapsed
 * desktop sidebar shows the same rail.
 */
export function AdminRail() {
  const { setOpenMobile } = useSidebar();
  return (
    <nav
      aria-label="Admin sections"
      className="sticky top-0 hidden h-dvh w-[5.5rem] shrink-0 flex-col gap-1 overflow-y-auto border-r border-sidebar-border bg-sidebar p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] text-sidebar-foreground md:flex xl:hidden"
    >
      <RailTiles onMenu={() => setOpenMobile(true)} onSearch={openSearch} />
    </nav>
  );
}

/**
 * Phone navigation (below 768px): a bottom tab bar with the daily sections and Menu. Menu lists
 * every section, in the sidebar's order, with the search field, and is marked current on the
 * pages it holds.
 */
export function AdminTabBar() {
  const current = adminNavItem(usePathname())?.href;
  const { setOpenMobile } = useSidebar();
  const sections = adminTabBarFor(useAdminNav());
  const inMenu = !sections.some((item) => item.href === current);
  return (
    <nav
      aria-label="Admin sections"
      data-admin-chrome=""
      className={cn("sticky bottom-0 z-30 mt-auto grid shrink-0 gap-1", TAB_COLUMNS[sections.length + 1] ?? "grid-cols-5", " border-t border-border bg-sidebar/95 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] text-sidebar-foreground backdrop-blur md:hidden")}
    >
      {sections.map((item) => (
        <SectionTile key={item.href} item={item} current={item.href === current} className="min-h-14" />
      ))}
      <ActionTile icon={Menu} label="Menu" current={inMenu} onClick={() => setOpenMobile(true)} className="min-h-14" />
    </nav>
  );
}
