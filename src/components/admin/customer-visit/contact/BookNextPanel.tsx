import type { ComponentType } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { VisitPanelProps } from "../types";
import BookNextBody from "./parts/BookNextBody";

/** Books the next visit, and moves or cancels a coming one. */
const BookNextPanel: ComponentType<VisitPanelProps> = ({ customerId, visit, onClose }) => (
  <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent aria-describedby={undefined} className="w-full max-w-md">
      <SheetHeader><SheetTitle>Book next</SheetTitle></SheetHeader>
      {customerId ? (
        <InlineErrorBoundary message="Couldn't load booking." resetKey={customerId}>
          <BookNextBody customerId={customerId} visit={visit.key} />
        </InlineErrorBoundary>
      ) : <p className="text-sm">Link a customer to this visit first.</p>}
    </SheetContent>
  </Sheet>
);
export default BookNextPanel;
