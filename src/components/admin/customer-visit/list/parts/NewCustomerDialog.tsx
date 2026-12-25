import type { Id } from "convex/_generated/dataModel";
import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import NewCustomerForm, { type Held, type Made } from "./NewCustomerForm";

/** "New customer" from today's list. */
export default function NewCustomerDialog({ everyone, onClose, onDone }: { everyone: boolean; onClose: () => void; onDone: (customerId: Id<"customers">, made: boolean) => void }) {
  const [held, setHeld] = useState<Held>(null);
  const { confirmDiscard } = useUnsavedGuard(held === "typed");
  const madeRef = useRef<Made>(null);
  return (
    <Dialog open onOpenChange={async (open) => { if (!open && held !== "saving" && await confirmDiscard()) onClose(); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>New customer</DialogTitle>
        <NewCustomerForm everyone={everyone} madeRef={madeRef} onHeld={setHeld} onDone={onDone} />
      </DialogContent>
    </Dialog>
  );
}
