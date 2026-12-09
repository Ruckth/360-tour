import de from "../../../messages/de.json";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import fr from "../../../messages/fr.json";
import hi from "../../../messages/hi.json";
import it from "../../../messages/it.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import ru from "../../../messages/ru.json";
import th from "../../../messages/th.json";
import zhCN from "../../../messages/zh-CN.json";
import { defaultLocale, isLocale, type Locale } from "@/i18n/routing";
import { withGuestPolicyFallback, type PublicMessages } from "@/lib/i18n/public-content";
import {
  ROUTE_SCOPED_NAMESPACES,
  SHARED_GUEST_NAMESPACES,
  type MessageNamespace,
  type RouteMessageGroup,
  type SecretMessageScope,
  type ShellMessages,
} from "@/lib/i18n/route-messages";

/**
 * The ONLY module that statically imports every locale dictionary. No TanStack Start
 * route or client component (transitively, outside `createServerFn` handlers) may
 * import it — the `locale-payloads` import-graph test fails if a client module
 * reaches here or any `messages/*.json`. Client components read the active locale's
 * messages from the intl provider (`useMessages()`) and pass that object into the
 * pure helpers in `public-content.ts`; server code uses `@/lib/i18n/server-content`.
 */
const messagesByLocale = {
  de,
  en,
  es,
  fr,
  hi,
  it,
  ja,
  ko,
  ru,
  th,
  "zh-CN": zhCN,
} satisfies Record<Locale, PublicMessages>;

export function normalizePublicLocale(locale?: string): Locale {
  if (locale && isLocale(locale)) return locale;
  if (locale?.toLowerCase() === "zh-cn") return "zh-CN";
  return defaultLocale;
}

const resolved = new Map<Locale, PublicMessages>();

/**
 * The active locale's full message dictionary, falling back to the default locale, with English for
 * any missing or blank guest policy string (resolved once per locale).
 */
export function getPublicMessages(locale?: string): PublicMessages {
  const key = normalizePublicLocale(locale);
  let messages = resolved.get(key);
  if (!messages) {
    messages = withGuestPolicyFallback(messagesByLocale[key], messagesByLocale[defaultLocale]);
    resolved.set(key, messages);
  }
  return messages;
}

/** Pick a specific subset of top-level namespaces from the resolved locale dictionary. */
export function pickPublicMessages<K extends MessageNamespace>(
  locale: string | undefined,
  namespaces: readonly K[],
): Pick<PublicMessages, K> {
  const full = getPublicMessages(locale);
  const picked = {} as Pick<PublicMessages, K>;
  for (const namespace of namespaces) {
    picked[namespace] = full[namespace];
  }
  return picked;
}

const sharedShellCache = new Map<string, ShellMessages>();

/**
 * Shared guest shell messages shipped by `__root.tsx`: shared namespaces plus minimal `Legal`
 * titles for `SiteFooter` links. For secret-link documents (which keep no route loader), appends
 * that document's own route-scoped namespaces.
 */
export function getSharedGuestMessages(
  locale?: string,
  secretScope?: SecretMessageScope,
): ShellMessages {
  const key = normalizePublicLocale(locale);
  const cacheKey = secretScope ? `${key}:${secretScope}` : key;
  let cached = sharedShellCache.get(cacheKey);
  if (!cached) {
    const full = getPublicMessages(key);
    const shared: ShellMessages = {
      ...pickPublicMessages(key, SHARED_GUEST_NAMESPACES),
      Legal: {
        privacy: { title: full.Legal.privacy.title },
        terms: { title: full.Legal.terms.title },
      },
    };
    if (secretScope) {
      Object.assign(shared, pickPublicMessages(key, ROUTE_SCOPED_NAMESPACES[secretScope]));
    }
    cached = shared;
    sharedShellCache.set(cacheKey, cached);
  }
  return cached;
}

const routeScopedCache = new Map<string, Record<string, unknown>>();

/** Route-scoped namespaces for a single guest route group, resolved and cached per locale. */
export function getRouteScopedMessages<G extends RouteMessageGroup>(
  locale: string | undefined,
  group: G,
): Pick<PublicMessages, (typeof ROUTE_SCOPED_NAMESPACES)[G][number]> {
  const key = normalizePublicLocale(locale);
  const cacheKey = `${key}:${group}`;
  let cached = routeScopedCache.get(cacheKey);
  if (!cached) {
    cached = pickPublicMessages(key, ROUTE_SCOPED_NAMESPACES[group]);
    routeScopedCache.set(cacheKey, cached);
  }
  return cached as Pick<PublicMessages, (typeof ROUTE_SCOPED_NAMESPACES)[G][number]>;
}
