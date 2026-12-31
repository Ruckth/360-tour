import { useMutation } from "convex/react";
import { useState, type FormEvent } from "react";
import { api } from "convex/_generated/api";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { errorText } from "@/shared/format/errors";
import type { OrderId } from "./types";
import { CheckoutDialogContent } from "./CheckoutLayers";

/** ⋯ › Label this bill: a few words so staff find it again. */
export default function BillLabel({ orderId, label, onClose }: { orderId: OrderId; label?: string; onClose: () => void }) {
  const save = useMutation(api.pos.commands.discardOrder.labelOrder);
  const [text, setText] = useState(label ?? "");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setProblem("");
    try {
      await save({ orderId, label: text });
      onClose();
    } catch (error) {
      setProblem(errorText(error, "Couldn’t save the label. Try again."));
      setSaving(false);
    }
  }
  return (
    <CheckoutDialogContent className="max-w-sm">
      <form onSubmit={submit} className="grid gap-4">
        <DialogHeader>
          <DialogTitle>Label this bill</DialogTitle>
          <DialogDescription>Staff see it in Orders. It is never on the receipt.</DialogDescription>
        </DialogHeader>
        <Input value={text} maxLength={40} aria-label="Label" placeholder="e.g. blue shirt" autoFocus onChange={(e) => setText(e.target.value)} />
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>Save</Button>
        </DialogFooter>
      </form>
    </CheckoutDialogContent>
  );
}
