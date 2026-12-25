import { ConvexError } from "convex/values";

export const errorText = (error: unknown, fallback = "That didn’t save. Try again.") =>
  error instanceof ConvexError && typeof (error.data as { message?: unknown })?.message === "string" ? (error.data as { message: string }).message : fallback;
