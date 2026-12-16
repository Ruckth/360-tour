import type { ReactNode } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";

/** Staff pay pages render only for `capabilities.staffPay` (the owner, while the switch is on); the server checks again. */
export function StaffPayGate({ children }: { children: ReactNode }) {
  if (useStaffAccess().capabilities.staffPay) return children;
  return (
    <section aria-labelledby="staff-pay-refused" className="grid max-w-xl gap-1 py-6">
      <h2 id="staff-pay-refused" className="text-base font-semibold text-foreground">Pay isn’t available</h2>
      <p className="text-sm text-muted-foreground">Only the owner sees staff pay, and only while it’s switched on.</p>
    </section>
  );
}
