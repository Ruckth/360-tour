import { useState } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import type { VisitPanelProps } from "../types";
import ContactBody from "./parts/ContactBody";

/** Call, message or email the customer, and correct what is on file. */
export default function ContactPanel({ customerId, onClose }: Pick<VisitPanelProps, "customerId" | "onClose">) {
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typed);
  return (
    <Sheet open onOpenChange={async (open) => { if (!open && await confirmDiscard()) onClose(); }}>
      <SheetContent aria-describedby={undefined} className="w-full max-w-md">
        <SheetHeader><SheetTitle>Contact</SheetTitle></SheetHeader>
        {customerId ? (
          <InlineErrorBoundary message="Couldn't load the contact details." resetKey={customerId}>
            <ContactBody customerId={customerId} onTyped={setTyped} />
          </InlineErrorBoundary>
        ) : <p className="text-sm">Link a customer to this visit first.</p>}
      </SheetContent>
    </Sheet>
  );
}
