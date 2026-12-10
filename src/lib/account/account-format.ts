import { ConvexError } from "convex/values";
import { DAY_MS, RESORT_OFFSET_MS } from "convex/shared/time";

/** Whole days from one resort date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The resort date of an instant. */
export const resortDateOf = (at: number) => new Date(at + RESORT_OFFSET_MS).toISOString().slice(0, 10);

/** The ConvexError code a guest-account write refused with, if any. */
export function errorCode(error: unknown): string | undefined {
  if (!(error instanceof ConvexError)) return undefined;
  const data: unknown = error.data;
  if (typeof data === "string") return data;
  if (data && typeof data === "object" && typeof (data as { code?: unknown }).code === "string") return (data as { code: string }).code;
  return undefined;
}
