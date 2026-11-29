"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { MaskedContact } from "convex/shared/phone";
import { lazy, Suspense, useRef, useState } from "react";
import { SearchBox, useDebounced } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/lib/staff-bookings";
import { staffDateTime } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { contactLabel, customerPath } from "./customer-ui";

const NewCustomerForm = lazy(() => import("./NewCustomerForm"));

export type Guest = { name: string; phone: string; email: string | null };
type Candidate = { _id: Id<"customers">; name: string; contact: MaskedContact; archived: boolean; mergedInto: Id<"customers"> | null };

/** One link write at a time, with its outcome shown where it happened. */
export function useGuestLinkWrite() {
  const link = useMutation(api.bookings.guestLinks.linkGuestCustomer);
  const unlink = useMutation(api.bookings.guestLinks.unlinkGuestCustomer);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const busy = useRef(false);
  /** Resolves to the error text, or null once done. */
  async function run(task: () => Promise<unknown>, success: string, failure: string) {
    if (busy.current) return "Wait for the last change to finish.";
    busy.current = true;
    setPending(true);
    setMessage(null);
    try {
      await task();
      setMessage({ error: false, text: success });
      return null;
    } catch (error) {
      const text = errorText(error, failure);
      setMessage({ error: true, text });
      return text;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return {
    pending,
    message,
    link: (bookingId: Id<"bookings">, customerId: Id<"customers">, expectedCustomerId: Id<"customers"> | null) =>
      run(() => link({ bookingId, customerId, expectedCustomerId }), "Guest linked to the customer.", "Couldn't link this guest. Try again."),
    unlink: (bookingId: Id<"bookings">, expectedCustomerId: Id<"customers"> | null) =>
      run(() => unlink({ bookingId, expectedCustomerId }), expectedCustomerId ? "Guest unlinked. History keeps the link." : "Left unlinked.", "Couldn't change this stay's customer. Try again."),
  };
}

export function WriteMessage({ message }: { message: { error: boolean; text: string } | null }) {
  return message
    ? <p role={message.error ? "alert" : "status"} className={cn("text-sm", message.error ? "text-destructive" : "text-muted-foreground")}>{message.text}</p>
    : <p role="status" className="sr-only" />;
}

/** Customers the guest's contact matches, each with Link. */
export function CandidateList({ candidates, disabled, onLink }: { candidates: Candidate[]; disabled: boolean; onLink: (customerId: Id<"customers">) => void }) {
  if (!candidates.length) return null;
  return (
    <ul aria-label="Customers with this guest's contact" className="grid gap-1">
      {candidates.map((candidate) => (
        <li key={candidate._id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
          <span className="grid min-w-0 flex-1">
            <a href={customerPath(candidate._id)} target="_blank" rel="noreferrer" className="truncate font-medium underline-offset-4 hover:underline">{candidate.name}</a>
            <span className="truncate text-xs text-muted-foreground">{contactLabel(candidate.contact)}</span>
          </span>
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onLink(candidate._id)}>Link</Button>
        </li>
      ))}
    </ul>
  );
}

/** Find any active customer by name, phone or email, or add the guest as a new one (with the duplicate check), then link. */
export function FindCustomerDialog({ open, guest, onClose, onLink }: {
  open: boolean; guest: Guest; onClose: () => void; onLink: (customerId: Id<"customers">) => Promise<string | null>;
}) {
  const [creating, setCreating] = useState(false);
  const close = () => { setCreating(false); onClose(); };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent>
        {creating ? (
          <Suspense fallback={<><DialogTitle className="sr-only">New customer</DialogTitle><Spinner label="Loading form" /></>}>
            <NewCustomerForm query="" initial={{ name: guest.name, phone: guest.phone, email: guest.email ?? "" }} onCancel={() => setCreating(false)}
              onLink={async (customerId) => { const failed = await onLink(customerId); if (!failed) close(); return failed; }} />
          </Suspense>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Choose customer</DialogTitle>
              <DialogDescription>Link the staying guest {guest.name} to a customer profile. The payer at Checkout can be someone else.</DialogDescription>
            </DialogHeader>
            {open ? <CustomerSearch onLink={async (customerId) => { const failed = await onLink(customerId); if (!failed) close(); return failed; }} /> : null}
            <Button variant="outline" className="justify-self-start" onClick={() => setCreating(true)}>New customer from guest details…</Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CustomerSearch({ onLink }: { onLink: (customerId: Id<"customers">) => Promise<string | null> }) {
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const results = useQuery(api.pos.customers.searchCustomers, search.length >= 2 ? { query: search } : "skip");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function choose(customerId: Id<"customers">) {
    setPending(true);
    setError("");
    setError((await onLink(customerId)) ?? "");
    setPending(false);
  }
  return (
    <div className="grid gap-2">
      <SearchBox value={query} onChange={setQuery} label="Name, phone or email" maxLength={200} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {search.length < 2 ? <p className="text-xs text-muted-foreground">Type at least 2 characters to search.</p>
        : results === undefined ? <Spinner label="Searching customers" />
        : results.length === 0 ? <p className="text-sm text-muted-foreground">No active customers match “{search}”.</p>
        : (
          <ul className="grid max-h-72 gap-1 overflow-y-auto">
            {results.map((customer) => (
              <li key={customer._id}>
                <button type="button" disabled={pending} onClick={() => void choose(customer._id)} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md border border-border px-3 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-60">
                  <span className="min-w-0 truncate font-medium">{customer.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">Link</span>
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

/**
 * The booking detail's Customer card, for company-wide staff: the staying guest's profile with View
 * customer and Unlink, or the contact matches, Choose customer and (under review) Leave unlinked.
 */
export function BookingGuestCustomer({ bookingId, guest }: { bookingId: Id<"bookings">; guest: Guest }) {
  const data = useQuery(api.bookings.guestLinks.bookingCustomer, { bookingId });
  const write = useGuestLinkWrite();
  const [finding, setFinding] = useState(false);
  if (data === undefined) return <Spinner label="Loading customer" />;
  if (data === null) return null;
  const linked = data.customer;
  const expected = linked?._id ?? null;
  return (
    <div className="grid gap-2 text-sm">
      {linked ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="grid min-w-0 flex-1">
            <span className="font-medium [overflow-wrap:anywhere]">{linked.name}{linked.mergedInto ? " (merged)" : ""}</span>
            <span className="text-xs text-muted-foreground">
              {contactLabel(linked.contact)}{data.link ? ` · ${data.link.source === "auto" ? "Linked from matching contact" : "Linked by staff"} ${staffDateTime(data.link.at)}` : ""}
            </span>
          </span>
          <ButtonLink href={customerPath(linked.mergedInto ?? linked._id)} size="sm" variant="outline">View customer</ButtonLink>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{data.review ? "Needs review: this guest's contact matches more than one customer." : data.link?.source === "staff" ? "Left unlinked by staff." : "Not linked to a customer."}</span>
          {data.review ? <Badge variant="muted">Needs review</Badge> : null}
        </div>
      )}
      {!linked ? <CandidateList candidates={data.candidates} disabled={write.pending} onLink={(customerId) => void write.link(bookingId, customerId, null)} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={write.pending} onClick={() => setFinding(true)}>{linked ? "Change customer…" : "Choose customer…"}</Button>
        {linked ? <Button size="sm" variant="ghost" disabled={write.pending} onClick={() => void write.unlink(bookingId, expected)}>Unlink</Button> : null}
        {!linked && data.review ? <Button size="sm" variant="ghost" disabled={write.pending} onClick={() => void write.unlink(bookingId, null)}>Leave unlinked</Button> : null}
      </div>
      <WriteMessage message={write.message} />
      <FindCustomerDialog open={finding} guest={guest} onClose={() => setFinding(false)} onLink={(customerId) => write.link(bookingId, customerId, expected)} />
    </div>
  );
}
