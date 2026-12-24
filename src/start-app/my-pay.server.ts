import { ConvexHttpClient } from "convex/browser";
import { api } from "convex/_generated/api";

/** Whether /my-pay exists on this deployment (the staff pay switch). A failed read counts as off. */
export async function myPayEnabled(): Promise<boolean> {
  const url = import.meta.env.VITE_CONVEX_URL;
  if (!url) return false;
  try {
    return await new ConvexHttpClient(url).query(api.services.pay.me.enabled, {});
  } catch {
    return false;
  }
}
