import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";
import NewCustomerForm, { tryAgain } from "./parts/NewCustomerForm";
import { RULE_TEXT } from "./parts/rules";

export type LinkCustomerProps = {
  /** The visit's address and the revision of its appointment, or of its booking for a stay. Keep them live. */
  visit: { key: string; appointmentRevision: number | null; bookingRevision?: number };
  /** Says which visit, under the title and to a screen reader. */
  name?: string;
  what?: string;
  className?: string;
  /** Linked. The page around this may already have taken the button away. */
  onLinked?: () => void;
};

/**
 * "Link customer": the button and everything behind it, for today's list and for the visit page. With
 * `openAll` the customer is searched by name; without it only their whole phone number or email finds them,
 * and the server counts the tries. A doctor's rule is told in the app's own dialog, which stays when the
 * visit, now linked, takes this button off the screen.
 */
export default function LinkCustomer({ visit, name, what, className, onLinked }: LinkCustomerProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" size="sm" className={cn("justify-self-start pointer-coarse:min-h-11", className)} onClick={() => setOpen(true)}>
        Link customer{name ? <span className="sr-only"> to {name}</span> : null}
      </Button>
      {open ? <LinkForm visit={visit} name={name} what={what} onLinked={onLinked} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function LinkForm({ visit, name, what, onClose, onLinked }: LinkCustomerProps & { onClose: () => void }) {
  const link = useMutation(api.visits.day.linkCustomer);
  const mine = useQuery(api.visits.access.mine, {});
  const confirm = useConfirm();
  const [match, setMatch] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const everyone = mine?.permissions.includes("openAll") ?? false;
  async function run(pick: { customerId?: Id<"customers">; match?: string }, several = false) {
    setBusy(true);
    setError("");
    try {
      const result = await link({
        visit: visit.key, ...pick,
        ...(visit.appointmentRevision === null ? { expectedBookingRevision: visit.bookingRevision ?? 0 } : { expectedAppointmentRevision: visit.appointmentRevision }),
      });
      if (result.kind === "noMatch") setError(several ? "Ask someone who can open any customer." : "No customer found with that phone or email.");
      else if (result.kind === "limited") setError(tryAgain(result.retryAt));
      else {
        onClose();
        onLinked?.();
        if (result.rule) await confirm({ title: "Customer linked", description: <span role="alert" className="font-semibold text-destructive">{RULE_TEXT[result.rule]}</span>, confirmLabel: "Done", cancelLabel: "Close" });
      }
    } catch (failure) {
      setError(errorText(failure, "Couldn’t link the customer. Check your connection and try again."));
    } finally {
      setBusy(false);
    }
  }
  const failed = error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent>
        <DialogTitle>Link customer</DialogTitle>
        <DialogDescription>{[name, what].filter(Boolean).join(", ") || "Who is this visit for?"}</DialogDescription>
        {adding ? (
          <>
            <NewCustomerForm name={name} everyone={everyone} onDone={(customerId) => void run({ customerId })} onMatch={(typed) => void run({ match: typed }, true)} />
            {failed}
            <Button variant="ghost" className="min-h-11" onClick={() => { setAdding(false); setError(""); }}>Back to search</Button>
          </>
        ) : (
          <div className="grid gap-3">
            <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); if (!everyone && match.trim()) void run({ match: match.trim() }); }}>
              <label className="grid gap-1 text-sm font-medium">
                {everyone ? "Name, phone or email" : "Whole phone number or email"}
                <Input value={match} onChange={(event) => { setMatch(event.target.value); setError(""); }} autoComplete="off" className="h-11" />
              </label>
              {everyone ? null : <Button type="submit" className="min-h-11" disabled={busy || !match.trim()}>Find and link</Button>}
            </form>
            {everyone && match.trim().length >= 2 ? (
              <InlineErrorBoundary message="Couldn't search customers." resetKey={match}>
                <Found query={match.trim()} busy={busy} onPick={(customerId) => void run({ customerId })} />
              </InlineErrorBoundary>
            ) : null}
            {failed}
            <Button variant="outline" className="min-h-11" onClick={() => { setAdding(true); setError(""); }}>New customer</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Found({ query, busy, onPick }: { query: string; busy: boolean; onPick: (customerId: Id<"customers">) => void }) {
  const found = useQuery(api.pos.customerSearch.customerSuggest, { query });
  if (!found) return <p role="status" className="text-sm text-muted-foreground">Searching…</p>;
  if (!found.customers.length) return <p role="status" className="text-sm text-muted-foreground">No customer found.</p>;
  return (
    <ul className="grid gap-1">
      {found.customers.map((customer) => (
        <li key={customer._id}>
          <Button variant="outline" disabled={busy} className="h-auto min-h-11 w-full justify-start whitespace-normal text-left" onClick={() => onPick(customer._id)}>
            Link {customer.name}
          </Button>
        </li>
      ))}
    </ul>
  );
}
