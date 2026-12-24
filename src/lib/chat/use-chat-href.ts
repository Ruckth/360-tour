import { useHydrated } from "@tanstack/react-router";
import { useLocale } from "use-intl";
import { usePathname, useSearchParams } from "@/platform/navigation";
import { buildChatHref } from "./navigation";

/**
 * The chat page's address, carrying the villa and the way back to this page. The query joins only once
 * the page is interactive: one stored copy of a public page answers every ad link (shared-pages.ts), so
 * its HTML can't hold the query of whoever asked first.
 */
export function useChatHref(propertySlug?: string | null) {
  const locale = useLocale();
  const pathname = usePathname();
  const search = useSearchParams();
  return buildChatHref({ locale, pathname, propertySlug, search: useHydrated() ? search : null });
}
