import { ConvexHttpClient } from "convex/browser";

/** One public Convex read for server rendering: null on failure or after 3 seconds, so the page can show its unavailable state. */
export async function readConvex<T>(
  operation: (client: ConvexHttpClient) => Promise<T>,
): Promise<T | null> {
  const url =
    process.env.NEXT_PUBLIC_CONVEX_URL ?? process.env.PUBLIC_CONVEX_URL;
  if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL is required");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(new ConvexHttpClient(url)),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 3000);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
