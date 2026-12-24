import { dangerouslyDeleteByTag } from "@vercel/functions";
import type { VillaInvalidation } from "@/lib/server/villa-runtime-cache";
import type { ClearedContent } from "./shared-pages";

/**
 * Removes every shared page built from this content, in all languages. The next visitor waits for a fresh
 * page instead of seeing the old one once more, so a new price shows at once.
 */
export async function clearSharedPages(content: ClearedContent): Promise<VillaInvalidation> {
  if (process.env.VERCEL !== "1") return { status: "local" };
  const context = (globalThis as { [key: symbol]: { get?: () => { purge?: unknown } } | undefined })[
    Symbol.for("@vercel/request-context")
  ]?.get?.();
  // Without it the SDK does nothing and still reports success.
  if (!context?.purge) return { status: "unconfirmed" };
  try {
    await dangerouslyDeleteByTag(content);
    return { status: "confirmed" };
  } catch {
    return { status: "unconfirmed" };
  }
}
