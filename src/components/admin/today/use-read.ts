import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useEffect, useState } from "react";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";

/** Asks a failed read again without reloading: skipped for one turn, Convex lets it go and then runs it anew. */
export function useAskAgain() {
  const [skipped, setSkipped] = useState(false);
  useEffect(() => {
    if (!skipped) return;
    const id = setTimeout(() => setSkipped(false));
    return () => clearTimeout(id);
  }, [skipped]);
  return [skipped, () => setSkipped(true)] as const;
}

export type Read<T> = { data: T | undefined; failed: boolean; pending: boolean; again: () => void };

/** One of Today's reads on its own: a failure stays here, and `args` "skip" (not this person's) asks nothing. */
export function useRead<Query extends FunctionReference<"query">>(query: Query, args: FunctionArgs<Query> | "skip"): Read<FunctionReturnType<Query>> {
  const [skipped, again] = useAskAgain();
  const result = useKeptQueryStatus(query, skipped ? "skip" : args);
  return {
    data: result.data as FunctionReturnType<Query> | undefined,
    failed: result.status === "error",
    pending: args !== "skip" && result.status === "pending",
    again,
  };
}
