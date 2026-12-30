import { AccountButton } from "@/components/admin/customer-visit/files/pieces/AccountButton";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { CalendarCheck, ChevronRight, CirclePlay, PanelLeft, Search, Shield, Wallet } from "lucide-react";
import Link from "@/platform/link";
import { usePathname, useRouter, useSearchParams } from "@/platform/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApprovalsNavButton } from "@/components/admin/AdminApprovals";
import { ADMIN_MENU, OPEN_ADMIN_SEARCH, RailTiles } from "@/components/admin/AdminNav";
import { RailBranchButton, SidebarBranchSwitcher } from "@/components/admin/branch/BranchSwitcher";
import { activeAdminSubLink, adminNavItem, searchAdminNav } from "@/components/admin/admin-routes";
import { MY_SERVICES } from "@/components/admin/admin-access";
import { useAdminNav, useStaffAccess } from "@/components/admin/staff-access";
import { useWaitingChatsBadge } from "@/components/admin/waiting-chats";
import { AdminRecordSearch, AdminSearchShortcuts } from "@/components/admin/AdminRecordSearch";
import { matchingActions, useSearchActions } from "@/components/admin/search-shortcuts";
import { useMyPayAvailable } from "@/components/staff-pay/use-my-pay";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { useIsMobile } from "@/hooks/use-mobile";
import { OpenHoldBadge } from "@/components/stock/open-hold-count";
import { cn } from "@/lib/utils";

// Clerk's own styles outrank utility classes, so its focus ring is given as a style object: the
// admin's 2px ring with an offset, like every other control.
const USER_BUTTON_APPEARANCE = {
  elements: {
    userButtonTrigger: {
      borderRadius: "9999px",
      "&:focus": { boxShadow: "none" },
      "&:focus-visible": { boxShadow: "0 0 0 2px var(--sidebar), 0 0 0 4px var(--sidebar-ring)" },
    },
  },
};

const noSubscription = () => () => {};
const platformShortcut = () => (/mac|iphone|ipad/i.test(navigator.platform) ? "⌘K" : "Ctrl K");

const mobileMenuGroups = ["Daily", "Grow", "Manage", "Configure"] as const;

function mobileMenuGroup(href: string): typeof mobileMenuGroups[number] {
  if (href === "/admin/settings") return "Configure";
  if (href === "/admin/leads" || href.startsWith("/admin/marketing/")) return "Grow";
  if (["/admin/today", "/admin/chats", "/admin/hotel", "/admin/staff/calendar", "/admin/checkout"].includes(href)) return "Daily";
  return "Manage";
}

export function AdminSidebar({ userEmail }: { userEmail?: string }) {
  const pathname = usePathname();
  const tab = useSearchParams().get("tab");
  const router = useRouter();
  const section = adminNavItem(pathname);
  const activeHref = section?.href;
  // Resolved on the whole section, not the filtered results, so searching can't move the highlight.
  const activeSub = section ? activeAdminSubLink(section, pathname, tab) : undefined;
  const { isMobile, setOpen, setOpenMobile, state } = useSidebar();
  // Approvals sit in this header on desktops and in the phone menu; on iPads the rail has them.
  const phone = useIsMobile();
  const profile = useQuery(api.settings.settings.publicProfile, {});
  const myPay = useMyPayAvailable();
  const { howTo, therapist: myServices } = useStaffAccess();
  const [query, setQuery] = useState("");
  // Under the empty box, from the moment it is used until something else on the page is.
  const [inSearch, setInSearch] = useState(false);
  useEffect(() => {
    if (!inSearch) return;
    // Not on blur: a list that went away as a menu item was pressed would move that item first.
    const leave = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-sidebar="sidebar"]')) setInSearch(false);
    };
    document.addEventListener("pointerdown", leave);
    document.addEventListener("focusin", leave);
    return () => {
      document.removeEventListener("pointerdown", leave);
      document.removeEventListener("focusin", leave);
    };
  }, [inSearch]);
  // Sections opened or closed by hand; otherwise only the current section shows its sub-pages.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const search = useRef<HTMLInputElement>(null);
  // "⌘K" on the server and during hydration, so both renders agree.
  const shortcut = useSyncExternalStore(noSubscription, platformShortcut, () => "⌘K");
  // Sub-pages are hidden in icon mode, so the section icon carries the highlight there.
  const iconMode = state === "collapsed" && !isMobile;
  // Expanding or collapsing (a toggle, or ⌘B) swaps the sidebar's controls for the other layout's.
  // If the focused one went with them, focus the toggle that replaced it. Only then: a page opening
  // checkout collapses it too, and AdminMain places focus on that page.
  const toggleUsed = useRef(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "b" && (event.metaKey || event.ctrlKey)) toggleUsed.current = true;
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  useEffect(() => {
    if (!toggleUsed.current) return;
    toggleUsed.current = false;
    const active = document.activeElement;
    if (!isMobile && (!active || active === document.body)) document.querySelector<HTMLElement>("[data-sidebar-toggle]")?.focus();
  }, [iconMode, isMobile]);
  const markToggled = () => {
    toggleUsed.current = true;
  };
  const searching = query.trim() !== "";
  const nav = useAdminNav();
  const results = searchAdminNav(query, nav);
  const groups = !searching && isMobile
    ? mobileMenuGroups.map(label => ({ label, items: results.filter(({ href }) => mobileMenuGroup(href) === label) })).filter(({ items }) => items.length)
    : [{ label: searching ? "Results" : "Workspace", items: results }];
  const waiting = useWaitingChatsBadge();
  const actions = useSearchActions();
  const firstHit = results[0]?.children?.[0]?.href ?? results[0]?.href ?? matchingActions(query, actions)[0]?.href;

  const close = () => {
    setQuery("");
    setInSearch(false);
    if (isMobile) setOpenMobile(false);
  };

  const focusSearch = useCallback(() => {
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
    // The field is hidden while the sidebar is collapsed; focus it once it's shown.
    requestAnimationFrame(() => requestAnimationFrame(() => search.current?.focus()));
  }, [isMobile, setOpen, setOpenMobile]);


  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      // Not behind an open dialog: it couldn't take focus, and would only expand a collapsed sidebar.
      if (document.querySelector('[role="dialog"][data-state="open"]:not([data-mobile]), [role="alertdialog"][data-state="open"]')) return;
      event.preventDefault();
      focusSearch();
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_ADMIN_SEARCH, focusSearch);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(OPEN_ADMIN_SEARCH, focusSearch);
    };
  }, [focusSearch]);

  // Collapsed on desktop: the same slim rail as on iPads, each section's name on hover and focus.
  if (iconMode) {
    return (
      <Sidebar variant="inset" collapsible="icon">
        <SidebarContent role="navigation" aria-label="Admin sections" className="items-center gap-1 px-0 py-1">
          <RailTiles first={{ icon: PanelLeft, label: "Expand sidebar", toggle: true, onClick: () => { markToggled(); setOpen(true); } }} onSearch={focusSearch} approvals />
        </SidebarContent>
        <SidebarFooter className="items-center gap-2 p-1 pb-2">
          <RailBranchButton />
          <AccountButton appearance={USER_BUTTON_APPEARANCE} />
        </SidebarFooter>
      </Sidebar>
    );
  }

  // ReUI c-sidebar-1: inset shell, compact workspace header, grouped nav and account footer.
  return (
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader className="gap-2 p-2">
        {/* The admin has no top bar: collapsing the sidebar lives here, Approvals beside search. In
            the drawer, room is left for its Close button. */}
        <div className={cn("flex h-12 items-center gap-1 rounded-lg pl-2 group-data-[collapsible=icon]:justify-center", isMobile && "pr-11")}>
          <span className="me-1 flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
            <Shield aria-hidden="true" className="size-4" />
          </span>
          <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
            <span className="truncate text-sm font-medium">{profile?.businessName ?? " "}</span>
            <span className="block truncate text-xs text-sidebar-foreground/70">Concierge operations</span>
          </span>
          {isMobile ? null : <SidebarTrigger data-sidebar-toggle="" onClick={markToggled} className="shrink-0 text-sidebar-foreground/70" />}
        </div>
        {/* The working branch: a switcher with two or more branches, static text with one. */}
        <SidebarBranchSwitcher />
        <div className="flex items-center gap-1 group-data-[collapsible=icon]:hidden">
          <div role="search" className="relative min-w-0 flex-1">
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-sidebar-foreground/60" />
            <SidebarInput
              ref={search}
              type="search"
              value={query}
              placeholder="Search admin…"
              aria-label="Search admin pages"
              aria-keyshortcuts={shortcut === "⌘K" ? "Meta+K" : "Control+K"}
              className={cn("pl-8 pr-10 text-base sm:text-sm [&::-webkit-search-cancel-button]:hidden", isMobile ? "h-11" : "h-9")}
              onChange={(event) => setQuery(event.target.value)}
              onFocus={() => setInSearch(true)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && searching && firstHit) {
                  event.preventDefault();
                  router.push(firstHit);
                  close();
                } else if (event.key === "Escape" && (query || inSearch)) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (query) setQuery("");
                  else setInSearch(false);
                }
              }}
            />
            {!isMobile ? (
              <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-sidebar-border px-1 font-mono text-xs text-sidebar-foreground/60">
                {searching ? "↵" : shortcut}
              </kbd>
            ) : null}
          </div>
          {!isMobile ? <ApprovalsNavButton look="icon" /> : phone ? (
            // The menu closes for the panel, so focus comes back to Menu.
            <ApprovalsNavButton
              look="icon"
              onOpen={() => {
                close();
                return document.querySelector<HTMLElement>(`[${ADMIN_MENU}]`);
              }}
            />
          ) : null}
        </div>
      </SidebarHeader>

      <SidebarContent role="navigation" aria-label="Admin sections">
        {inSearch && !query.trim() ? (
          <AdminSearchShortcuts onOpen={close} />
        ) : null}
        {groups.map(({ label: groupLabel, items }) => <SidebarGroup key={groupLabel}>
          <SidebarGroupLabel>{groupLabel}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => {
                const { href, label, icon: Icon, children } = item;
                const current = href === activeHref;
                const expanded = searching || (toggled[href] ?? current);
                const subShown = current && expanded && children?.some((child) => child.href === activeSub);
                const highlighted = current && !subShown;
                return (
                  <SidebarMenuItem key={href}>
                    <SidebarMenuButton asChild isActive={highlighted} tooltip={label} className={cn(isMobile && "h-11", children?.length && "pr-11")}>
                      <Link href={href} aria-current={highlighted ? "page" : undefined} onClick={close}>
                        <Icon aria-hidden="true" />
                        <span>{label}</span>
                        {href === "/admin/chats" && waiting ? (
                          <span className="ml-auto rounded-full bg-destructive px-1.5 text-[11px] font-semibold leading-5 text-white">
                            <span aria-hidden="true">{waiting.text}</span>
                            <span className="sr-only">{waiting.label}</span>
                          </span>
                        ) : null}
                      </Link>
                    </SidebarMenuButton>
                    {children?.length && !searching ? (
                      <SidebarMenuAction
                        // A full 44px tap target in the drawer, the height of its row.
                        className={cn(isMobile && "right-0 top-0! size-11 after:hidden")}
                        aria-label={`${expanded ? "Hide" : "Show"} ${label} pages`}
                        aria-expanded={expanded}
                        onClick={() => setToggled((prev) => ({ ...prev, [href]: !expanded }))}
                      >
                        <ChevronRight aria-hidden="true" className={cn("transition-transform", expanded && "rotate-90")} />
                      </SidebarMenuAction>
                    ) : null}
                    {children?.length && expanded ? (
                      <SidebarMenuSub
                        data-stock-pages={href === "/admin/stock/balances" && !searching ? "" : undefined}
                        data-hotel-pages={href === "/admin/hotel" && !searching && state === "expanded" ? "" : undefined}
                      >
                        {children.map((child) => (
                          <SidebarMenuSubItem key={child.href}>
                            <SidebarMenuSubButton asChild isActive={child.href === activeSub} className={cn(isMobile && "h-11")}>
                              <Link
                                href={child.href}
                                aria-current={child.href === activeSub ? "page" : undefined}
                                onClick={close}
                              >
                                <span>{child.label}</span>
                                {child.href === "/admin/stock/purchasing" ? <OpenHoldBadge /> : null}
                              </Link>
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        ))}
                      </SidebarMenuSub>
                    ) : null}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>)}
        {searching ? <AdminRecordSearch query={query} onOpen={close} /> : null}
        {/* Once a record or an action is listed, "no pages" is only said to screen readers. */}
        <p role="status" className={results.length ? "sr-only" : "px-2 py-3 text-sm text-sidebar-foreground/70 [[aria-label='Matching_records']:has(a)~&]:sr-only"}>
          {!searching ? "" : results.length ? `${results.length} ${results.length === 1 ? "section" : "sections"} found` : `No pages match “${query.trim()}”.`}
        </p>
      </SidebarContent>

      <SidebarFooter className="p-2">
        <SidebarSeparator className="mx-0" />
        <SidebarMenu>
          {howTo ? (
            <SidebarMenuItem>
              <SidebarMenuButton asChild isActive={pathname.startsWith("/admin/how-to")} tooltip="How-to guides" className={cn(isMobile && "h-11")}>
                <Link href="/admin/how-to" onClick={close}>
                  <CirclePlay aria-hidden />
                  <span>How-to guides</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {myServices ? (
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="My services" className={cn(isMobile && "h-11")}>
                <Link href={MY_SERVICES} onClick={close}>
                  <CalendarCheck aria-hidden />
                  <span>My services</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {myPay ? (
            <SidebarMenuItem>
              <SidebarMenuButton asChild tooltip="My pay" className={cn(isMobile && "h-11")}>
                <Link href="/my-pay" onClick={close}>
                  <Wallet aria-hidden />
                  <span>My pay</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
        </SidebarMenu>
        <div className="flex items-center gap-2 px-2 py-2 group-data-[collapsible=icon]:justify-center">
          <AccountButton appearance={USER_BUTTON_APPEARANCE} />
          <span className="min-w-0 break-all text-xs text-sidebar-foreground/70 group-data-[collapsible=icon]:hidden">
            {userEmail ?? "Admin account"}
          </span>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
