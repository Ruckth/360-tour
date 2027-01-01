import { useAuth, useUser } from "@clerk/tanstack-react-start";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQuery } from "convex/react";
import { Hand } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { hasCode, saveCode, startHandOver } from "./lock";

/** Locks this browser on one form for the customer to fill in. Nothing for a form staff fill in. */
export default function HandOverButton({ visit, formKey, customerId }: { visit: string; formKey: string; customerId: Id<"customers"> | null }) {
  const forms = useQuery(api.visits.forms.list, {});
  const { sessionId } = useAuth();
  const email = useUser().user?.primaryEmailAddress?.emailAddress ?? "";
  const [choosing, setChoosing] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  if (!customerId || forms?.find((form) => form.key === formKey)?.staffOnly !== false) return null;
  // The dialog goes first: left open behind the lock, it would hold the keyboard.
  const lock = () => { setChoosing(false); startHandOver({ session: sessionId ?? "", email, visit, formKey, customerId }); };
  async function choose() {
    setBusy(true);
    await saveCode(email, code);
    lock();
  }
  return (
    <>
      <Button type="button" variant="ghost" className="min-h-11 -ml-4 justify-self-start" onClick={() => hasCode(email) ? lock() : setChoosing(true)}>
        <Hand aria-hidden className="size-4" />Hand to customer
      </Button>
      {choosing ? (
        <Dialog open onOpenChange={setChoosing}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Choose your code</DialogTitle>
              <DialogDescription>You need it to get this device back. It hides the other pages from the customer; it can’t protect a device someone takes apart.</DialogDescription>
            </DialogHeader>
            <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); if (code.length === 4) void choose(); }}>
              <Input autoFocus type="password" inputMode="numeric" autoComplete="off" maxLength={4} aria-label="4-digit code" value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} />
              <Button type="submit" className="min-h-11" disabled={busy || code.length !== 4}>Lock and hand over</Button>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
