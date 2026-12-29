import { createHash, timingSafeEqual } from "node:crypto";
import { MAX_SLUG_LENGTH, SLUG_PATTERN } from "convex/shared/slug";
import type { VillaInvalidation } from "@/lib/server/villa-runtime-cache";
import type { SharedContent } from "./shared-pages";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function validSlugs(value: unknown): value is { slugs: string[] } {
  if (!value || typeof value !== "object" || !("slugs" in value) || !Array.isArray(value.slugs)) return false;
  return value.slugs.length >= 1 && value.slugs.length <= 2 && value.slugs.every((slug) =>
    typeof slug === "string" && slug.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(slug));
}

const isServicesEdit = (value: unknown): value is { services: true } =>
  Boolean(value) && typeof value === "object" && (value as { services?: unknown }).services === true;

const isContactsEdit = (value: unknown): value is { contacts: true } =>
  Boolean(value) && typeof value === "object" && (value as { contacts?: unknown }).contacts === true;

/** Every kind of shared page shows the contacts. */
const ALL_PAGES: readonly SharedContent[] = ["static", "villas", "services", "settings"];

const usableSecret = (secret: string | undefined): secret is string =>
  secret !== undefined && /^[A-Za-z0-9_-]{32,}$/.test(secret);

/** Whether Convex can clear this deployment's copies after a staff edit. */
export const acceptsInvalidation = (env: Record<string, string | undefined> = process.env) =>
  usableSecret(env.START_VILLA_INVALIDATION_SECRET);

/**
 * Convex calls this after a staff edit guests can see: `{ slugs }` for a villa (both on a rename),
 * `{ services: true }` for the service list, `{ contacts: true }` for the resort's contacts. The villa data goes first, so a page made again reads new data.
 */
export async function handleVillaInvalidation(
  request: Request,
  secret: string | undefined,
  expire: (slug: string) => Promise<VillaInvalidation>,
  clearPages: (content: SharedContent) => Promise<VillaInvalidation>,
) {
  const respond = (status: number, headers: Record<string, string> = {}) => new Response(null, {
    status, headers: { "Cache-Control": "no-store", ...headers },
  });
  if (!usableSecret(secret)) return respond(404);
  const header = request.headers.get("authorization");
  if (!header || !timingSafeEqual(digest(header), digest("Bearer " + secret))) return respond(401);
  if (request.headers.get("content-type") !== "application/json") return respond(415);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return respond(400);
  }
  const steps = isContactsEdit(payload) ? ALL_PAGES.map((content) => () => clearPages(content))
    : isServicesEdit(payload) ? [() => clearPages("services")]
    : validSlugs(payload) ? [...[...new Set(payload.slugs)].map((slug) => () => expire(slug)), () => clearPages("villas")]
    : null;
  if (!steps) return respond(400);
  let local = false;
  for (const step of steps) {
    const { status } = await step();
    // Never acknowledge an edit the shared cache did not confirm; the caller retries.
    if (status === "unconfirmed") return respond(503, { "Retry-After": "1" });
    local ||= status === "local";
  }
  return respond(204, local ? { "X-Villa-Cache-Scope": "process" } : {});
}
