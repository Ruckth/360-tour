"use client";

import { useQueries, type RequestForQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useMemo } from "react";
import Link from "@/platform/link";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { canOpenCustomers } from "../admin-access";
import { useStaffAccess } from "../staff-access";
import { chasePath } from "./customer-chase";
import { TOUCH } from "./customer-ui";

type Count = FunctionReturnType<typeof api.pos.customerFollowUps.chaseDueCount>;

/** "To chase: 3 due now" (due today or overdue), "99+", or just "To chase" while the count loads or if it fails. */
export function chaseDueText(count: Count | Error | undefined) {
  if (!count || count instanceof Error) return "To chase";
  return `To chase: ${count.more ? "99+" : count.count} due now`;
}

/**
 * Today's link into the To chase queue (customers with something due today or overdue), for
 * company-wide staff with Customers; nobody else gets it or its read. A failed count only drops the number.
 */
export function ChaseDueLink({ className }: { className?: string }) {
  const allowed = canOpenCustomers(useStaffAccess());
  const today = useResortBusinessDate();
  const requests = useMemo(() => {
    const all: RequestForQueries = {};
    if (allowed) all.count = { query: api.pos.customerFollowUps.chaseDueCount, args: { today } };
    return all;
  }, [allowed, today]);
  const { count } = useQueries(requests) as { count?: Count | Error };
  if (!allowed) return null;
  return (
    // The Due now view lists exactly what this counts: operational items due today or overdue, never outreach.
    <Link href={chasePath("dueNow")} className={cn("inline-flex items-center text-sm font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH, className)}>
      {chaseDueText(count)}
    </Link>
  );
}
