"use client";

import { Menu, Search, type LucideIcon } from "lucide-react";
import type { ReactElement } from "react";
import Link from "@/platform/link";
import { usePathname } from "@/platform/navigation";
import { adminTabBarFor } from "@/components/admin/admin-access";
import { ApprovalsNavButton, useAdminApprovals } from "@/components/admin/AdminApprovals";
import { adminNavItem, type AdminNavItem } from "@/components/admin/admin-routes";
import { RailBranchButton } from "@/components/admin/branch/BranchSwitcher";
import { useAdminNav } from "@/components/admin/staff-access";
import { useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWaitingChatsBadge, type WaitingBadge } from "@/components/admin/waiting-chats";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

/** Asks the sidebar to open with its search field focused (it owns the field and the results). */
export const OPEN_ADMIN_SEARCH = "admin:open-search";
const openSearch = () => window.dispatchEvent(new Event(OPEN_ADMIN_SEARCH));

/** Marks the phone tab bar's Menu, where focus returns after a panel opened from the phone menu. */
export const ADMIN_MENU = "data-admin-menu";

type TileProps = { icon: LucideIcon; label: string; current?: boolean; className?: string };

const tile = (current: boolean | undefined, className?: string) =>
  cn(
    "flex flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring",
    current
      ? "bg-sidebar-accent text-sidebar-accent-foreground"
      : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
    className,
  );

const COUNT_BADGE = "rounded-full bg-destructive px-1 text-center text-[11px] font-semibold leading-4 text-white";

function TileBody({ icon: Icon, label, fullLabel, badge }: TileProps & { fullLabel?: string; badge?: WaitingBadge | null }) {
  return (
    <>
      <span className="relative">
        <Icon aria-hidden="true" className="size-5" />
        {badge ? <span aria-hidden="true" data-testid="nav-waiting-badge" className={cn("absolute -top-1.5 left-3 min-w-5", COUNT_BADGE)}>{badge.text}</span> : null}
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

/** A rail button: the icon alone, named by its tooltip (hover or keyboard focus) and its accessible name. */
const railTile = (current?: boolean) =>
  cn(
    "relative flex size-10 shrink-0 items-center justify-center rounded-xl outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:size-11",
    current
      ? "bg-sidebar-accent text-sidebar-accent-foreground"
      : "text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
  );

function RailTip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

type RailAction = { icon: LucideIcon; label: string; onClick: () => void; toggle?: boolean };

function RailButton({ icon: Icon, label, onClick, toggle }: RailAction) {
  return (
    <RailTip label={label}>
      <button type="button" onClick={onClick} data-sidebar-toggle={toggle ? "" : undefined} className={railTile()}>
        <Icon aria-hidden="true" className="size-5" />
        <span className="sr-only">{label}</span>
      </button>
    </RailTip>
  );
}

/**
 * The rail's tiles: `first` (Menu, or expanding the collapsed sidebar), Search, Approvals when
 * `approvals`, then every section as its icon. Names show on hover and keyboard focus.
 */
export function RailTiles({ first, onSearch, approvals }: { first: RailAction; onSearch: () => void; approvals: boolean }) {
  const current = adminNavItem(usePathname())?.href;
  const nav = useAdminNav();
  const waiting = useWaitingChatsBadge();
  return (
    <>
      <RailButton {...first} />
      <RailButton icon={Search} label="Search" onClick={onSearch} />
      {approvals ? <ApprovalsNavButton look="tile" side="right" /> : null}
      <div aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-sidebar-border" />
      {nav.map((item) => {
        const here = item.href === current;
        const badge = item.href === "/admin/chats" ? waiting : null;
        return (
          <RailTip key={item.href} label={item.label}>
            <Link href={item.href} aria-current={here ? "page" : undefined} className={railTile(here)}>
              <item.icon aria-hidden="true" className="size-5" />
              <span className="sr-only">{item.label}{badge ? `, ${badge.label}` : ""}</span>
              {badge ? <span aria-hidden="true" data-testid="nav-waiting-badge" className={cn("absolute -top-0.5 -right-0.5 min-w-4", COUNT_BADGE)}>{badge.text}</span> : null}
            </Link>
          </RailTip>
        );
      })}
    </>
  );
}

/**
 * iPad navigation (768–1279px): a slim rail of every section's icon, always visible, with
 * Approvals and the branch. Menu expands it to the full sidebar, with sub-pages, search and the
 * account. The collapsed desktop sidebar shows the same rail.
 */
export function AdminRail() {
  const { isMobile, setOpenMobile } = useSidebar();
  // Approvals and the branch render only while this rail is the navigation on screen, so they
  // exist once: the sidebar holds them on desktops, the phone menu on phones.
  const phone = useIsMobile();
  const shown = isMobile && !phone;
  return (
    <nav
      aria-label="Admin sections"
      className="sticky top-0 hidden h-dvh w-14 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-sidebar-border bg-sidebar px-1.5 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] text-sidebar-foreground md:flex xl:hidden"
    >
      <RailTiles first={{ icon: Menu, label: "Menu", onClick: () => setOpenMobile(true) }} onSearch={openSearch} approvals={shown} />
      {shown ? <RailBranchButton className="mt-auto" /> : null}
    </nav>
  );
}

/**
 * Phone navigation (below 768px): a bottom tab bar with Menu first, at the left, then the daily
 * sections. Menu lists every section, in the sidebar's order, with the search field and Approvals,
 * and is marked current on the pages it holds. While approvals wait, a bell floats above Menu: two
 * taps to approve. It sits in its own 3.5rem row (AdminShell lifts bars pinned to the bottom by as
 * much), so it never covers the end of the page.
 */
export function AdminTabBar() {
  const current = adminNavItem(usePathname())?.href;
  const { setOpenMobile } = useSidebar();
  const sections = adminTabBarFor(useAdminNav());
  const inMenu = !sections.some((item) => item.href === current);
  const approvals = useAdminApprovals();
  // Phones only: on iPads the rail holds the bell, and this bar is hidden.
  const phone = useIsMobile();
  const waiting = phone && approvals?.state === "ready" && approvals.count > 0;
  const columns = TAB_COLUMNS[sections.length + 1] ?? "grid-cols-5";
  return (
    <div data-admin-chrome="" className="pointer-events-none sticky bottom-0 z-30 mt-auto shrink-0 md:hidden">
      {waiting ? (
        <div data-approvals-float="" className={cn("grid h-14 items-start px-1", columns)}>
          <div className="pointer-events-auto justify-self-center">
            {/* Closing the panel returns focus to Menu, which stays when the bell goes. */}
            <ApprovalsNavButton look="float" side="top" onOpen={() => document.querySelector<HTMLElement>(`[${ADMIN_MENU}]`)} />
          </div>
        </div>
      ) : null}
      <nav
        aria-label="Admin sections"
        className={cn("pointer-events-auto grid gap-1 border-t border-border bg-sidebar/95 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] text-sidebar-foreground backdrop-blur", columns)}
      >
        <button type="button" {...{ [ADMIN_MENU]: "" }} onClick={() => setOpenMobile(true)} className={tile(inMenu, "min-h-14")}>
          <TileBody icon={Menu} label="Menu" />
        </button>
        {sections.map((item) => (
          <SectionTile key={item.href} item={item} current={item.href === current} className="min-h-14" />
        ))}
      </nav>
    </div>
  );
}
