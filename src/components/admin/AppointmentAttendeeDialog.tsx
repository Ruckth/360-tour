import { useId, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { appointmentRevision } from "convex/shared/appointmentWindow";
import { useDebounced } from "@/components/admin/admin-bulk";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { RULE_TEXT } from "@/components/admin/customer-visit/list/parts/rules";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/shared/format/errors";

/** One more row than this from the search means there are others. */
const SHOWN = 20;

export function AppointmentAttendeeDialog({ appointment, onClose }: { appointment: Doc<"appointments">; onClose: () => void }) {
  const searchId = useId();
  const reasonId = useId();
  const [expectedRevision] = useState(() => appointmentRevision(appointment));
  const [q, setQ] = useState("");
  const [selection, setSelection] = useState<{ id: Id<"customers"> | null; name: string }>();
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const query = useDebounced(q.trim());
  const attendees = useQuery(api.pos.customers.searchCustomers, useForToday(query.length >= 2 ? { query } : "skip"));
  const current = useQuery(api.pos.customers.getCustomer, useForToday(appointment.attendeeId ? { customerId: appointment.attendeeId } : "skip"));
  const setAttendee = useMutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee);

  /** The linked person's doctor's rule: told before the dialog closes. Null while the visit page is off. */
  const [rule, setRule] = useState<"hold" | "gentle" | "doctor">();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selection || !reason.trim() || pending) return;
    setPending(true);
    setError("");
    try {
      const said = await setAttendee({ appointmentId: appointment._id, expectedRevision, customerId: selection.id, reason });
      if (said) setRule(said);
      else onClose();
    } catch (err) {
      setError(errorText(err, "Could not update the attendee."));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Verify attendee</DialogTitle>
          <DialogDescription>Confirm who actually attended or will attend this appointment. The selected customer may see this visit in their guest account.</DialogDescription>
        </DialogHeader>
        {rule ? (
          <div className="grid gap-3">
            <p role="alert" className="text-sm font-medium">Saved. {RULE_TEXT[rule]}</p>
            <Button type="button" className="justify-self-end" onClick={onClose}>Done</Button>
          </div>
        ) : <form onSubmit={save} className="grid gap-3">
          {appointment.attendeeId ? <p className="text-sm">Current attendee · {current === undefined ? "Loading…" : current?.name ?? "Customer unavailable"}</p> : null}
          {selection ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{selection.id ? `Selected attendee · ${selection.name}` : "Remove attendee link"}</span>
              <Button type="button" variant="ghost" disabled={pending} onClick={() => setSelection(undefined)}>Back to search</Button>
            </div>
          ) : (
            <>
              <label className="grid gap-1 text-sm" htmlFor={searchId}>
                Find customer
                <Input id={searchId} value={q} onChange={(event) => setQ(event.target.value)} maxLength={200} placeholder="Name, phone or email" />
              </label>
              {query.length >= 2 ? attendees === undefined ? <p role="status" className="text-sm text-muted-foreground">Searching…</p>
                : attendees.length ? (
                  <ul className="max-h-44 divide-y divide-border overflow-y-auto border-y border-border">
                    {attendees.slice(0, SHOWN).map((customer) => (
                      <li key={customer._id}>
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={customer._id === appointment.attendeeId}
                          className="h-auto min-h-11 w-full justify-between rounded-none px-1 text-start whitespace-normal"
                          onClick={() => setSelection({ id: customer._id, name: customer.name })}
                        >
                          <span>{customer.name}</span>
                          <span className="break-all text-xs text-muted-foreground">{customer.contact ? contactLabel(customer.contact) : [customer.email, customer.phone].filter(Boolean).join(" · ")}</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted-foreground">No customers match.</p> : null}
              {query.length >= 2 && attendees && attendees.length > SHOWN ? <p role="status" className="text-xs text-muted-foreground">More matches: type more</p> : null}
              {appointment.attendeeId ? (
                <Button type="button" variant="ghost" className="-ms-4 justify-self-start" onClick={() => setSelection({ id: null, name: "" })}>Remove link</Button>
              ) : null}
            </>
          )}
          <label htmlFor={reasonId} className="grid gap-1 text-sm">
            {selection?.id === null ? "Reason for removing the link" : "How did you verify this attendee?"}
            <Textarea id={reasonId} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} disabled={pending} required />
          </label>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!selection || !reason.trim() || pending}>{pending ? "Saving…" : "Save attendee"}</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>
  );
}
