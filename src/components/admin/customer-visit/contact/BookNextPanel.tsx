import type { ComponentType } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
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
        </InlineErrorBoundary>
      ) : <p className="text-sm">Link a customer to this visit first.</p>}
    </SheetContent>
  </Sheet>
);
export default BookNextPanel;
