import { isLocale, type Locale } from "@/i18n/routing";
import type { ContactFacts } from "@/lib/server/contact-facts";
import { bypassesI18n } from "@/lib/i18n-exempt";
import {
  isSecretMessageScope,
  type SecretMessageScope,
  type ShellMessages,
} from "@/lib/i18n/route-messages";
import { secretRouteTemplate } from "./secret-route";
import { pathLocale } from "../request-locale";
import { SHARED_ANSWER_HEADER, SHARED_HELD_HEADER } from "../shared-pages";

export type ShellRequest = {
  locale: Locale;
  guest: boolean;
  auth?: boolean;
  secretScope?: SecretMessageScope;
};

export type ShellLoaderData = {
  locale: Locale;
  guest: boolean;
  publicShell: boolean;
  messages: ShellMessages;
  resort: string;
  site: string;
  /** Settings' contact details for the first HTML; absent when they couldn't be read in time. */
  contact?: ContactFacts | null;
};

const SECRET_ROUTE_SCOPES: Readonly<Record<string, SecretMessageScope>> = {
  "/booking/pay": "pay",
  "/pay/$token": "guestPay",
  "/booking/success": "success",
  "/trip/$token": "trip",
  "/receipt/$token": "receipt",
};

/** Maps a secret-link pathname to its closed message scope enum (never returns a token). */
function secretMessageScopeForPath(pathname: string): SecretMessageScope | undefined {
  const template = secretRouteTemplate(pathname);
  return template ? SECRET_ROUTE_SCOPES[template] : undefined;
}

export function shellRequestForPath(pathname: string): ShellRequest {
  const guest = !bypassesI18n(pathname);
  const auth = pathname.startsWith("/sign-in") || pathname.startsWith("/sign-up");
  const secretScope = guest ? secretMessageScopeForPath(pathname) : undefined;
  return {
    locale: pathLocale(pathname),
    guest,
    auth,
    ...(secretScope ? { secretScope } : {}),
  };
}

export function validateShellInput(value: unknown): ShellRequest {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid shell request");
  }
  const { locale, guest, auth, secretScope } = value as Record<string, unknown>;
  if (
    typeof locale !== "string" ||
    !isLocale(locale) ||
    typeof guest !== "boolean" ||
    (auth !== undefined && typeof auth !== "boolean") ||
    (secretScope !== undefined && !isSecretMessageScope(secretScope))
  ) {
    throw new Error("Invalid shell request");
  }
  return {
    locale,
    guest,
    ...(auth !== undefined ? { auth } : {}),
    ...(secretScope !== undefined ? { secretScope } : {}),
  };
}

export type ShellLoaderDeps = {
  getCookie: (name: string) => string | undefined;
  getSharedGuestMessages: (locale?: string, secretScope?: SecretMessageScope) => ShellMessages;
  getResortName: (locale?: string) => string;
  siteUrl: () => string;
};

/**
 * Pure server logic for `__root.tsx`'s `loadShell`.
 * Admin, display, dev, service-fulfillment and my-pay routes receive an empty message dictionary and
 * `publicShell: false`; guest and auth routes receive only the shared shell namespaces (plus the
 * active secret document's namespaces when serving a secret-link page).
 */
export function loadShellData(data: ShellRequest, deps: ShellLoaderDeps): ShellLoaderData {
  const publicShell = data.guest || Boolean(data.auth);
  if (!publicShell) {
    return {
      locale: data.locale,
      guest: false,
      publicShell: false,
      messages: {},
      resort: "",
      site: "",
    };
  }

  let resolvedLocale: Locale = data.locale;
  if (data.auth) {
    const cookieLocale = deps.getCookie("NEXT_LOCALE");
    if (cookieLocale && isLocale(cookieLocale)) {
      resolvedLocale = cookieLocale;
    }
  }

  return {
    locale: resolvedLocale,
    guest: data.guest,
    publicShell: true,
    messages: deps.getSharedGuestMessages(resolvedLocale, data.guest ? data.secretScope : undefined),
    resort: deps.getResortName(resolvedLocale),
    site: deps.siteUrl(),
  };
}

/**
 * A page built without the contacts Settings has now is never shared, whatever its own loader says. With
 * them, the shell's own data call may be; a document is marked by its page, and a sign-in page never.
 */
export function markShellAnswer({ auth }: Pick<ShellRequest, "auth">, current: boolean, rpc: boolean, setResponseHeader: (name: string, value: string) => void) {
  if (!current) setResponseHeader(SHARED_HELD_HEADER, "contacts");
  else if (!auth && rpc) setResponseHeader(SHARED_ANSWER_HEADER, "settings");
}
