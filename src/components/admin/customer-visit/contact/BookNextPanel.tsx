import type { ComponentType } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useMayBook } from "@/components/admin/may-book";
import { useAdminNav } from "@/components/admin/staff-access";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import type { VisitPanelProps } from "../types";
import BookNextBody from "./parts/BookNextBody";

/** Books the next visit, and moves or cancels a coming one. `visit`: the one it starts from; null for someone who has none. */
const BookNextPanel: ComponentType<Pick<VisitPanelProps, "customerId" | "onClose"> & { visit: Pick<VisitPanelProps["visit"], "key"> | null }> = ({ customerId, visit, onClose }) => (
  <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent aria-describedby={undefined} className="w-full max-w-md">
      <SheetHeader><SheetTitle>{visit ? "Book next" : "Book a visit"}</SheetTitle></SheetHeader>
      {customerId ? (
        <InlineErrorBoundary message="Couldn't load booking." resetKey={customerId}>
          <BookNextBody customerId={customerId} visit={visit?.key} />
          <OnCalendar customerId={customerId} />
        </InlineErrorBoundary>
      ) : <p className="text-sm">Link a customer to this visit first.</p>}
    </SheetContent>
  </Sheet>
);

/** The booking bar with this customer in it, for what this window doesn't do. Only for who has the calendar: the visit team books here. */
function OnCalendar({ customerId }: { customerId: NonNullable<VisitPanelProps["customerId"]> }) {
  const mayBook = useMayBook(), calendar = useAdminNav().some((page) => page.href === "/admin/staff/calendar");
  if (!mayBook || !calendar) return null;
  return <Link href={staffCalendarHref({ customerId })} className="inline-flex min-h-11 items-center justify-self-start text-sm font-medium underline underline-offset-4">Several people or the waiting list: on the calendar</Link>;
}
export default BookNextPanel;
