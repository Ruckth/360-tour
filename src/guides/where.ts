import type { LucideIcon } from "lucide-react";
import type { Guide, GuideScreen, GuideStep, Move } from "convex/shared/guides/types";
import { activeAdminSubLink, adminNavItem } from "@/components/admin/admin-routes";

/**
 * How to get to a page. Nobody writes this down: the names, the order and the icon come from the app's own menu
 * (ADMIN_NAV), so a page that is renamed or moved changes the directions of every guide with it.
 */
export function whereIs(href: string): { icon: LucideIcon; section: string; sub?: string } {
  const { pathname, searchParams } = new URL(href, "https://app.invalid");
  const section = adminNavItem(pathname);
  if (!section) throw new Error(`${href} is not in the menu`);
  const active = activeAdminSubLink(section, pathname, searchParams.get("tab"));
  return { icon: section.icon, section: section.label, sub: section.children?.find((child) => child.href === active)?.label };
}

/** "Stock", "Counts"; on a phone the menu comes first. */
export function pathOf(href: string, screen: GuideScreen = "computer"): string[] {
  const { section, sub } = whereIs(href);
  return [...(screen === "phone" ? ["Menu"] : []), section, ...(sub ? [sub] : [])];
}

/** The same path as presses on the real menu, ending where step 1 begins. */
export function wayTo({ page }: Pick<Guide, "page">, screen: GuideScreen): GuideStep {
  const { section, sub } = whereIs(page.href), path = pathOf(page.href, screen).join(" › ");
  const tap = (role: "button" | "link", name: string): Move => ({ act: "tap", on: { role, name } });
  return {
    id: "way",
    do: { en: `Go to ${path}.`, th: `ไปที่ ${path}` },
    moves: [
      ...(screen === "phone" ? [tap("button", "Menu")] : []),
      ...(sub ? [tap("button", `Show ${section} pages`), tap("link", sub)] : [tap("link", section)]),
      ...(page.enter ? [{ act: "tap" as const, on: page.enter }] : []),
    ],
    expect: { on: page.there },
  };
}
