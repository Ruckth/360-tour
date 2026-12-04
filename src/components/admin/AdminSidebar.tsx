"use client";

import { UserButton } from "@/platform/auth";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { CalendarCheck, ChevronRight, Search, Shield } from "lucide-react";
import Link from "@/platform/link";
import { usePathname, useRouter, useSearchParams } from "@/platform/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { OPEN_ADMIN_SEARCH, RailTiles } from "@/components/admin/AdminNav";
import { SidebarBranchSwitcher } from "@/components/admin/branch/BranchSwitcher";
import { activeAdminSubLink, adminNavItem, searchAdminNav } from "@/components/admin/admin-routes";
import { useAdminNav } from "@/components/admin/staff-access";
import { useWaitingChatsBadge } from "@/components/admin/waiting-chats";
import { AdminRecordSearch } from "@/components/admin/AdminRecordSearch";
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
  useSidebar,
} from "@/components/ui/sidebar";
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
  const profile = useQuery(api.settings.settings.publicProfile, {});
  const [query, setQuery] = useState("");
  // Sections opened or closed by hand; otherwise only the current section shows its sub-pages.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const search = useRef<HTMLInputElement>(null);
  // "⌘K" on the server and during hydration, so both renders agree.
  const shortcut = useSyncExternalStore(noSubscription, platformShortcut, () => "⌘K");
  // Sub-pages are hidden in icon mode, so the section icon carries the highlight there.
  const iconMode = state === "collapsed" && !isMobile;
  const searching = query.trim() !== "";
  const nav = useAdminNav();
  const results = searchAdminNav(query, nav);
  const groups = !searching && isMobile
    ? mobileMenuGroups.map(label => ({ label, items: results.filter(({ href }) => mobileMenuGroup(href) === label) })).filter(({ items }) => items.length)
    : [{ label: searching ? "Results" : "Workspace", items: results }];
  const waiting = useWaitingChatsBadge();
  const firstHit = results[0]?.children?.[0]?.href ?? results[0]?.href;

  const close = () => {
    setQuery("");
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

  // Collapsed on desktop: the same labelled rail as on iPads, so no section is an unnamed icon.
  if (iconMode) {
    return (
      <Sidebar variant="inset" collapsible="icon">
        <SidebarContent role="navigation" aria-label="Admin sections" className="gap-1 p-1">
          <RailTiles onMenu={() => setOpen(true)} onSearch={focusSearch} />
        </SidebarContent>
        <SidebarFooter className="items-center p-2">
          <UserButton appearance={USER_BUTTON_APPEARANCE} />
        </SidebarFooter>
      </Sidebar>
    );
  }

  // ReUI c-sidebar-1: inset shell, compact workspace header, grouped nav and account footer.
  return (
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader className="gap-2 p-2">
        <div className="flex h-12 items-center gap-2 rounded-lg px-2 group-data-[collapsible=icon]:justify-center">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
            <Shield aria-hidden="true" className="size-4" />
          </span>
          <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
            <span className="truncate text-sm font-medium">{profile?.businessName ?? " "}</span>
            <span className="block truncate text-xs text-sidebar-foreground/70">Concierge operations</span>
          </span>
        </div>
        {/* The working branch: a switcher with two or more branches, static text with one. */}
        <SidebarBranchSwitcher />
        <div role="search" className="relative group-data-[collapsible=icon]:hidden">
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
            onKeyDown={(event) => {
              if (event.key === "Enter" && searching && firstHit) {
                event.preventDefault();
                router.push(firstHit);
                close();
              } else if (event.key === "Escape" && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
          {!isMobile ? (
            <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-sidebar-border px-1 font-mono text-xs text-sidebar-foreground/60">
              {searching ? "↵" : shortcut}
            </kbd>
          ) : null}
        </div>
      </SidebarHeader>

      <SidebarContent role="navigation" aria-label="Admin sections">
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
                      <SidebarMenuSub data-stock-pages={href === "/admin/stock/balances" && !searching ? "" : undefined}>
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
        <p role="status" className={results.length ? "sr-only" : "px-2 py-3 text-sm text-sidebar-foreground/70"}>
          {!searching ? "" : results.length ? `${results.length} ${results.length === 1 ? "section" : "sections"} found` : `No pages match “${query.trim()}”.`}
        </p>
        {searching ? <AdminRecordSearch query={query} onOpen={close} /> : null}
      </SidebarContent>

      <SidebarFooter className="p-2">
        <SidebarSeparator className="mx-0" />
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="My services" className={cn(isMobile && "h-11")}>
              <Link href="/service-fulfillment" onClick={close}>
                <CalendarCheck aria-hidden />
                <span>My services</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="flex items-center gap-2 px-2 py-2 group-data-[collapsible=icon]:justify-center">
          <UserButton appearance={USER_BUTTON_APPEARANCE} />
          <span className="min-w-0 break-all text-xs text-sidebar-foreground/70 group-data-[collapsible=icon]:hidden">
            {userEmail ?? "Admin account"}
          </span>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
