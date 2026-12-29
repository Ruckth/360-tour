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
import type { WaitingBadge } from "@/components/admin/waiting-chats";
import { useWaitingBadges } from "@/components/admin/waiting-transfers";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

/** Asks the sidebar to open with its search field focused (it owns the field and the results). */
export const OPEN_ADMIN_SEARCH = "admin:open-search";
const openSearch = () => window.dispatchEvent(new Event(OPEN_ADMIN_SEARCH));

/** Marks the phone tab bar's Menu, where focus returns after a panel opened from the phone menu. */
export const ADMIN_MENU = "data-admin-menu";

const COUNT_BADGE = "rounded-full bg-destructive px-1 text-center text-[11px] font-semibold leading-4 text-white";

/** Phone tab bar motion: 320ms, switched off for people who ask for less motion. */
const TAB_MOTION = "duration-[320ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none";
/** The current tab (or Menu, on pages it holds) grows by this much more than the others. */
const CURRENT_GROW = 2.4;

/** A phone tab: a full-height tap target that shares the row; the current one grows to make room for its pill. */
const phoneTab = (current: boolean) =>
  cn(
    "group/tab flex min-h-14 min-w-0 basis-0 items-center justify-center outline-none transition-[flex-grow]",
    TAB_MOTION,
    current ? "grow-[2.4]" : "grow",
  );

/** The icon alone; the current tab's pill is dark and carries its label. A phone narrower than 360px trims the pill's padding. */
const phonePill = (current: boolean) =>
  cn(
    "flex h-11 max-w-full items-center justify-center rounded-full px-[min(0.75rem,3.4vw)] transition-[background-color,color] max-[359px]:px-2.5 group-focus-visible/tab:ring-2 group-focus-visible/tab:ring-sidebar-ring",
    TAB_MOTION,
    current
      ? "bg-sidebar-primary text-sidebar-primary-foreground"
      : "text-sidebar-foreground/75 group-hover/tab:bg-sidebar-accent/60 group-hover/tab:text-sidebar-accent-foreground",
  );

type PhoneTabProps = { icon: LucideIcon; label: string; current: boolean; fullLabel?: string; badge?: WaitingBadge | null };

/**
 * A tab's pill. The label is always in the DOM, collapsed to no width on the other tabs, so every
 * tab keeps its visible-label-based accessible name. Its width and fade animate with CSS only.
 */
function PhoneTabBody({ icon: Icon, label, fullLabel, badge, current }: PhoneTabProps) {
  return (
    <span data-pill={current ? "current" : undefined} className={phonePill(current)}>
      <span className="relative flex shrink-0">
        <Icon aria-hidden="true" className="size-5" />
        {badge ? (
          current ? (
            <span aria-hidden="true" data-testid="nav-waiting-badge" className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-destructive ring-2 ring-sidebar-primary" />
          ) : (
            <span aria-hidden="true" data-testid="nav-waiting-badge" className={cn("absolute -top-1.5 left-3 min-w-5", COUNT_BADGE)}>{badge.text}</span>
          )
        ) : null}
      </span>
      <span
        className={cn(
          "grid min-w-0 transition-[grid-template-columns,opacity]",
          TAB_MOTION,
          current ? "grid-cols-[minmax(0,1fr)] opacity-100" : "grid-cols-[minmax(0,0fr)] opacity-0",
        )}
      >
        <span className="overflow-hidden whitespace-nowrap text-[13px] leading-4 font-semibold">
          <span className="block pl-2">
            {label}
            {/* The visible short name stays first in the accessible name (WCAG 2.5.3). */}
            {fullLabel && fullLabel !== label ? <span className="sr-only"> ({fullLabel})</span> : null}
            {badge ? <span className="sr-only">, {badge.label}</span> : null}
          </span>
        </span>
      </span>
    </span>
  );
}

function SectionTab({ item, current }: { item: AdminNavItem; current: boolean }) {
  const label = item.shortLabel ?? item.label;
  const waiting = useWaitingBadges();
  return (
    <Link href={item.href} aria-current={current ? "page" : undefined} title={item.label} className={phoneTab(current)}>
      <PhoneTabBody icon={item.icon} label={label} fullLabel={item.label} badge={waiting[item.href] ?? null} current={current} />
    </Link>
  );
}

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
  const waiting = useWaitingBadges();
  return (
    <>
      <RailButton {...first} />
      <RailButton icon={Search} label="Search" onClick={onSearch} />
      {approvals ? <ApprovalsNavButton look="tile" side="right" /> : null}
      <div aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-sidebar-border" />
      {nav.map((item) => {
        const here = item.href === current;
        const badge = waiting[item.href];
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
 * and is marked current on the pages it holds. While approvals wait, or ran out unseen, a bell floats above Menu: two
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
  const waiting = phone && approvals?.state === "ready" && (approvals.count > 0 || approvals.missed > 0);
  // Menu's column and its bell share one width: both rows use the same padding, gap and grow rules,
  // and the bell row's filler holds the other tabs' share, gaps included.
  const total = sections.length + CURRENT_GROW;
  const filler = { flexGrow: total - (inMenu ? CURRENT_GROW : 1), flexBasis: `${(sections.length - 1) * 0.25}rem` };
  return (
    <div data-admin-chrome="" className="pointer-events-none sticky bottom-0 z-30 mt-auto shrink-0 md:hidden">
      {waiting ? (
        <div data-approvals-float="" className="flex h-14 items-start gap-1 px-1">
          <div className={cn("flex min-w-0 basis-0 justify-center transition-[flex-grow]", TAB_MOTION, inMenu ? "grow-[2.4]" : "grow")}>
            <div className="pointer-events-auto">
              {/* Closing the panel returns focus to Menu, which stays when the bell goes. */}
              <ApprovalsNavButton look="float" side="top" onOpen={() => document.querySelector<HTMLElement>(`[${ADMIN_MENU}]`)} />
            </div>
          </div>
          <div aria-hidden="true" className={cn("flex transition-[flex-grow]", TAB_MOTION)} style={filler} />
        </div>
      ) : null}
      <nav
        aria-label="Admin sections"
        className="pointer-events-auto flex gap-1 border-t border-border bg-sidebar/95 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] text-sidebar-foreground backdrop-blur"
      >
        <button type="button" {...{ [ADMIN_MENU]: "" }} onClick={() => setOpenMobile(true)} className={phoneTab(inMenu)}>
          <PhoneTabBody icon={Menu} label="Menu" current={inMenu} />
        </button>
        {sections.map((item) => (
          <SectionTab key={item.href} item={item} current={item.href === current} />
        ))}
      </nav>
    </div>
  );
}
