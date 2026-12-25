import type { ComponentType } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { VisitPanelProps } from "../types";
import ContactBody from "./parts/ContactBody";

/** Call, message or email the customer, and correct what is on file. */
const ContactPanel: ComponentType<VisitPanelProps> = ({ customerId, onClose }) => (
  <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent aria-describedby={undefined} className="w-full max-w-md">
      <SheetHeader><SheetTitle>Contact</SheetTitle></SheetHeader>
      {customerId ? (
        <InlineErrorBoundary message="Couldn't load the contact details." resetKey={customerId}>
          <ContactBody customerId={customerId} />
        </InlineErrorBoundary>
      ) : <p className="text-sm">Link a customer to this visit first.</p>}
    </SheetContent>
  </Sheet>
);
export default ContactPanel;
