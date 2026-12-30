import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";

export type RefundToPay = FunctionReturnType<typeof api.pos.commands.returnItems.toPay>["rows"][number];

/** Checkout with the list of refunds still to pay open. */
export const REFUNDS_TO_PAY_PATH = "/admin/checkout?refunds=1";

/** Refunds a return promised and nobody has given back yet, the soonest due first. Nothing while loading or when the read fails. */
export function useRefundsToPay(allowed: boolean) {
  return useKeptQueryStatus(api.pos.commands.returnItems.toPay, allowed ? {} : "skip").data ?? null;
}

const SOON = 2 * 86_400_000;
/** Due within two days, or overdue. */
export const dueSoon = (rows: readonly RefundToPay[], now: number) => rows.filter((row) => row.dueAt <= now + SOON);
