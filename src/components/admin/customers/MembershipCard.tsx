"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortMidnight } from "convex/shared/time";
import { useId } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { staffDate } from "@/lib/staff-time";
import { cn } from "@/lib/utils";

const day = (iso: string) => staffDate(resortMidnight(iso));
const STATE: Record<"active" | "expired" | "ended" | "upcoming", { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "success" },
  upcoming: { label: "Starts later", tone: "info" },
  expired: { label: "Expired", tone: "muted" },
  ended: { label: "Refunded or voided", tone: "muted" },
};

/**
 * The profile's paid membership (Customers Phase 4d): the active plan with its benefit and end date,
 * and earlier ones. Bought at Checkout, never renewed automatically, and separate from the earned
 * value tier shown on the Value card.
 */
export function MembershipCard({ customerId, className }: { customerId: Id<"customers">; className?: string }) {
  const resortDate = useResortBusinessDate();
  const data = useQuery(api.pos.memberships.customerMembership, { customerId, resortDate });
  const headingId = useId();
  const past = data?.history.filter((row) => row.state !== "active") ?? [];
  return (
    <section aria-labelledby={headingId} className={cn("grid content-start gap-3", className)} data-testid="membership-card">
      <div className="grid gap-0.5">
        <h3 id={headingId} className="text-lg font-semibold">Membership</h3>
        <p className="text-xs text-muted-foreground">Paid plan, separate from the earned tier.</p>
      </div>
      {data === undefined ? <SkeletonRows label="Loading membership" rows={1} /> : (
        <>
          {data.active.length ? data.active.map(plan => (
            <div key={plan.id} className="grid gap-1 rounded-lg border border-border p-3">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                {plan.name}
                <StatusBadge tone="success" label="Active" />
              </p>
              <p className="text-sm">{plan.benefit} at Checkout</p>
              <p className="text-xs text-muted-foreground">Since {day(plan.startsOn)} · until {day(plan.endsOn)} · no auto-renew</p>
              {data.selling ? null : <p className="text-xs text-muted-foreground">Memberships are switched off at Checkout, so member prices aren&apos;t applied now.</p>}
            </div>
          )) : (
            <p className="text-sm text-muted-foreground">Not a member. A plan can be sold at Checkout{data.selling ? "." : " once memberships are switched on."}</p>
          )}
          {past.length ? (
            <ul className="grid gap-1.5" aria-label="Earlier memberships">
              {past.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="min-w-0">{row.name} <span className="text-muted-foreground">· {day(row.startsOn)} – {day(row.endsOn)}</span></span>
                  <StatusBadge tone={STATE[row.state].tone} label={STATE[row.state].label} />
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}
