import { getCache, waitUntil } from "@vercel/functions";
import { ConvexHttpClient } from "convex/browser";
import {
  createBoundedMemoryCache,
  createRuntimeCacheSource,
  type VillaCacheScope,
  type VillaInvalidation,
  type VillaRuntimeCache,
} from "@/lib/server/villa-runtime-cache";
import { createVillaReader, type VillaPage, type VillaReadTrace } from "@/lib/server/villa-reads";
import type { VillaCatalog } from "@/lib/villas";
import type { VillaCacheObservation } from "@/start-app/guest/room-route";

// Start server villa reads. Anonymous raw DTOs are cached for 60 s in the Vercel Runtime
// Cache (bounded in-memory elsewhere) and localized per request. Never import next/* or
// React server APIs here, and never use this for scene subscriptions or private data.

export { VillaUnavailableError } from "@/lib/server/villa-reads";
export type { VillaPage } from "@/lib/server/villa-reads";

let runtimeCache: VillaRuntimeCache | undefined;
const cache = () => (runtimeCache ??= process.env.VERCEL === "1" ? getCache() : createBoundedMemoryCache());

/**
 * Where the runtime cache lives for this request. Hosted: shared when the Vercel request
 * context supplies one or the SDK has a configured endpoint; otherwise the SDK silently falls
 * back to per-process memory (`hosted-process`). Off Vercel: local development memory.
 */
export function villaCacheScope(env: Record<string, string | undefined> = process.env): VillaCacheScope {
  if (env.VERCEL !== "1") return "local";
  const context = (globalThis as { [key: symbol]: { get?: () => { cache?: unknown } } | undefined })[
    Symbol.for("@vercel/request-context")
  ]?.get?.();
  if (context?.cache) return "shared";
  if (env.RUNTIME_CACHE_DISABLE_BUILD_CACHE === "true" || !env.RUNTIME_CACHE_ENDPOINT || !env.RUNTIME_CACHE_HEADERS) {
    return "hosted-process";
  }
  try {
    JSON.parse(env.RUNTIME_CACHE_HEADERS);
    return "shared";
  } catch {
    return "hosted-process";
  }
}

const source = createRuntimeCacheSource({
  cache,
  client: (url) => new ConvexHttpClient(url),
  waitUntil: (pending) => {
    if (process.env.VERCEL === "1") waitUntil(pending);
  },
  scope: () => villaCacheScope(),
});
const reader = createVillaReader(source);

export type StartVillaRead = {
  page: VillaPage | null;
  /**
   * `hit`: fresh cache entry. `stale`: answered without waiting on the origin, either a cached
   * entry past its 60 s freshness (refreshing in the background) or, with `recovery`, saved data
   * during an outage. `miss`: the request waited on the origin.
   */
  cache: VillaCacheObservation;
  recovery?: VillaReadTrace["recovery"];
};

/**
 * `page: null` is an authoritative miss (404). Throws `VillaUnavailableError` (status 503,
 * `retryAfterSeconds`) when a cold outage has no saved data, and a plain Error when unconfigured.
 */
export async function getStartVilla(slug: string, locale: string): Promise<StartVillaRead> {
  const trace: VillaReadTrace = {};
  const page = await reader.getVilla(slug, locale, trace);
  const cacheState: VillaCacheObservation = trace.fallback ? "stale"
    : trace.storage ? "bypass"
    : trace.runtimeCache ?? "miss";
  return trace.recovery ? { page, cache: cacheState, recovery: trace.recovery } : { page, cache: cacheState };
}

/** Value for a Preview-only diagnostic response header, e.g. `x-villa-cache`. */
export function villaCacheHeader({ cache: state, recovery }: StartVillaRead) {
  return recovery ? `${state}; ${recovery}` : state;
}

export async function getStartVillaCatalog(locale: string): Promise<VillaCatalog & Pick<StartVillaRead, "recovery">> {
  const trace: VillaReadTrace = {};
  const catalog = await reader.getCatalog(locale, trace);
  return trace.recovery ? { ...catalog, recovery: trace.recovery } : catalog;
}
/** Complete paged sitemap inventory; a failure retains only the last complete list. */
export const getStartVillaSlugs = (): Promise<string[]> => reader.getSlugs();
/**
 * Trusted server callers only (after authenticating the request): expire one villa's cached
 * detail plus the shared catalog/sitemap/review reads, or every villa entry without a slug.
 * Only `confirmed` proves every worker will miss; on `unconfirmed` retry (entries still
 * expire after 60 s). `local` means local development without a shared cache.
 */
export const expireStartVillaCache = (slug?: string): Promise<VillaInvalidation> => source.expire(slug);
