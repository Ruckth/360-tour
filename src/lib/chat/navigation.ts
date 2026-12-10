import { unsafeHref, withSearch, type Href } from "@/platform/href";
import { localizeHref, stripLocalePrefix } from "@/i18n/routing";
import { isSecretPath } from "@/start-app/guest/secret-route";

export const CHAT_RETURN_TO_PARAM = "returnTo";

const CHAT_RETURN_ORIGIN = "https://seaview.local";

type SearchValue = URLSearchParams | string | null | undefined;

export function usesFloatingChatOnMobile(pathname: string) {
  const page = stripLocalePrefix(pathname).replace(/\/$/, "");
  // Booking, account and private pay pages have their own bottom controls and help/chat links.
  return page !== "" && page !== "/booking" && !page.startsWith("/booking/") && !page.startsWith("/rooms/") &&
    page !== "/account" && !page.startsWith("/account/") && page !== "/pay" && !page.startsWith("/pay/");
}

function normalizeSearch(search: SearchValue) {
  const value = typeof search === "string" ? search : search?.toString() ?? "";
  return value.startsWith("?") ? value.slice(1) : value;
}

export function getPathWithSearch(pathname: string, search: SearchValue) {
  const normalizedSearch = normalizeSearch(search);
  return normalizedSearch ? `${pathname}?${normalizedSearch}` : pathname;
}

export function buildChatHref({
  locale,
  pathname,
  propertySlug,
  search,
}: {
  locale: string;
  pathname: string;
  propertySlug?: string | null;
  search?: SearchValue;
}) {
  const params = new URLSearchParams();

  if (propertySlug) {
    params.set("property", propertySlug);
  }

  // A secret-link page's address never goes into the chat link (it would land in the chat URL and its records).
  if (stripLocalePrefix(pathname) !== "/chat" && !isSecretPath(pathname)) {
    params.set(CHAT_RETURN_TO_PARAM, getPathWithSearch(pathname, search));
  }

  return localizeHref(withSearch("/chat", params), locale);
}

export function getSafeChatReturnTo(value: string | null): Href | null {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;

  try {
    const url = new URL(value, CHAT_RETURN_ORIGIN);
    if (url.origin !== CHAT_RETURN_ORIGIN) return null;
    // An older chat link may point back at a secret-link page: never reuse its address.
    if (stripLocalePrefix(url.pathname) === "/chat" || isSecretPath(url.pathname)) return null;
    const path = `${url.pathname}${url.search}${url.hash}`;
    // Parsing can fold "/./\\host" into "//host": check the final path again.
    if (path.startsWith("//") || path.startsWith("/\\")) return null;
    // From the URL: a same-site path, checked above.
    return unsafeHref(path);
  } catch {
    return null;
  }
}
