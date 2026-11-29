"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { MaskedContact } from "convex/shared/phone";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { SearchBox, useDebounced } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Toast, useToast } from "@/components/ui/toast";
import { errorText } from "@/lib/staff-bookings";
import { staffDateTime } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { linkSourceText, type LinkState } from "./customer-stays";
import { contactLabel, customerPath, REVIEW_PATH, TOUCH } from "./customer-ui";

const NewCustomerForm = lazy(() => import("./NewCustomerForm"));

export type Guest = { name: string; phone: string; email: string | null };
type Candidate = { _id: Id<"customers">; name: string; contact: MaskedContact; archived: boolean; mergedInto: Id<"customers"> | null };
type Toasts = ReturnType<typeof useToast>;

/** "Ann (…4821)": a customer as a toast names them, with the masked contact that tells namesakes apart. */
export function customerLabel(customer: { name: string; contact: MaskedContact }) {
  const contact = customer.contact.kind === "phone" ? `…${customer.contact.last4}` : customer.contact.kind === "email" ? customer.contact.masked : "";
  return contact ? `${customer.name} (${contact})` : customer.name;
}

/**
 * Every stay link write: one at a time, its error kept beside the row that failed (`key`), and its
 * success as a toast with Undo. Undo sends the new state as the expected one and restores the old:
 * back to review, back to the previous customer, or unlinked. Pass the page's toast to share it.
 */
export function useGuestLinks(shared?: Toasts) {
  const link = useMutation(api.bookings.guestLinks.linkGuestCustomer);
  const unlink = useMutation(api.bookings.guestLinks.unlinkGuestCustomer);
  const own = useToast();
  const toast = shared ?? own;
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const busy = useRef(false);

  const restore = (bookingId: Id<"bookings">, before: LinkState, now: LinkState) =>
    before.review ? unlink({ bookingId, expected: now, reopenReview: true })
      : before.customerId ? link({ bookingId, customerId: before.customerId, expected: now })
      : unlink({ bookingId, expected: now });

  /** Resolves to the error text, or null once done. */
  async function change(key: string, bookingId: Id<"bookings">, before: LinkState, task: () => Promise<LinkState>, success: string, failure: string) {
    if (busy.current) return "Wait for the last change to finish.";
    busy.current = true;
    setPending(key);
    setError(null);
    try {
      const now = await task();
      toast.show(success, { label: "Undo", run: async () => {
        try { await restore(bookingId, before, now); } catch (cause) { throw new Error(errorText(cause, "Couldn't undo this change. Open the stay to check it."), { cause }); }
      } });
      return null;
    } catch (cause) {
      const text = errorText(cause, failure);
      setError({ key, text });
      return text;
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  return {
    toast,
    pending,
    busy: pending !== null,
    errorFor: (key: string) => (error?.key === key ? error.text : ""),
    link: (key: string, bookingId: Id<"bookings">, customerId: Id<"customers">, before: LinkState, success: string) =>
      change(key, bookingId, before, () => link({ bookingId, customerId, expected: before }), success, "Couldn't link this stay. Try again."),
    unlink: (key: string, bookingId: Id<"bookings">, before: LinkState, success: string) =>
      change(key, bookingId, before, () => unlink({ bookingId, expected: before }), success, "Couldn't change this stay's customer. Try again."),
  };
}

export function RowError({ text }: { text: string }) {
  return text ? <p role="alert" className="text-sm text-destructive">{text}</p> : null;
}

/** Customers the guest's contact matches, each with Link and a View link that opens the profile in a new tab. */
export function CandidateList({ candidates, guestName, disabled, onLink }: {
  candidates: Candidate[]; guestName: string; disabled: boolean; onLink: (candidate: Candidate) => void;
}) {
  if (!candidates.length) return null;
  return (
    <ul aria-label={`Customers with ${guestName}'s contact`} className="grid gap-1">
      {candidates.map((candidate) => (
        <li key={candidate._id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
          <span className="grid min-w-0 flex-1">
            <a href={customerPath(candidate._id)} target="_blank" rel="noreferrer" aria-label={`View ${candidate.name} (opens in a new tab)`} className={cn("inline-flex items-center truncate font-medium underline-offset-4 hover:underline", TOUCH)}>{candidate.name}</a>
            <span className="truncate text-xs text-muted-foreground">{contactLabel(candidate.contact)}</span>
          </span>
          <Button size="sm" variant="outline" disabled={disabled} aria-label={`Link ${guestName} to ${customerLabel(candidate)}`} onClick={() => onLink(candidate)}>Link</Button>
        </li>
      ))}
    </ul>
  );
}

/** Find any active customer (Customers search: masked contact) or add the guest as a new one (with the duplicate check), then link. */
export function FindCustomerDialog({ open, guest, onClose, onLink }: {
  open: boolean; guest: Guest; onClose: () => void; onLink: (customer: { _id: Id<"customers">; name: string; contact?: MaskedContact }) => Promise<string | null>;
}) {
  const [creating, setCreating] = useState(false);
  const close = () => { setCreating(false); onClose(); };
  const linkAndClose = async (customer: { _id: Id<"customers">; name: string; contact?: MaskedContact }) => {
    const failed = await onLink(customer);
    if (!failed) close();
    return failed;
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent>
        {creating ? (
          <Suspense fallback={<><DialogTitle className="sr-only">New customer</DialogTitle><Spinner label="Loading form" /></>}>
            <NewCustomerForm query="" initial={{ name: guest.name, phone: guest.phone, email: guest.email ?? "" }} onCancel={() => setCreating(false)}
              onLink={(customerId, details) => linkAndClose({ _id: customerId, name: details?.name ?? guest.name })} />
          </Suspense>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Choose customer</DialogTitle>
              <DialogDescription>Link the staying guest {guest.name} to a customer profile. The payer at Checkout can be someone else.</DialogDescription>
            </DialogHeader>
            {open ? <CustomerSearch guestName={guest.name} onLink={linkAndClose} /> : null}
            <Button variant="outline" className="justify-self-start" onClick={() => setCreating(true)}>New customer from guest details…</Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The directory's own search (company-wide, masked contact), so namesakes can be told apart. */
function CustomerSearch({ guestName, onLink }: { guestName: string; onLink: (customer: { _id: Id<"customers">; name: string; contact: MaskedContact }) => Promise<string | null> }) {
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const results = useQuery(api.pos.customers.listCustomers, search.length >= 2 ? { query: search, archived: false, paginationOpts: { numItems: 10, cursor: null } } : "skip");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function choose(customer: { _id: Id<"customers">; name: string; contact: MaskedContact }) {
    setPending(true);
    setError("");
    setError((await onLink(customer)) ?? "");
    setPending(false);
  }
  return (
    <div className="grid gap-2">
      <SearchBox value={query} onChange={setQuery} label="Name, phone or email" maxLength={200} />
      <RowError text={error} />
      {search.length < 2 ? <p className="text-xs text-muted-foreground">Type at least 2 characters to search.</p>
        : results === undefined ? <Spinner label="Searching customers" />
        : results.page.length === 0 ? <p className="text-sm text-muted-foreground">No active customers match “{search}”.</p>
        : (
          <ul className="grid max-h-72 gap-1 overflow-y-auto">
            {results.page.map((customer) => (
              <li key={customer._id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm">
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{customer.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{contactLabel(customer.contact)}</span>
                </span>
                <a href={customerPath(customer._id)} target="_blank" rel="noreferrer" aria-label={`View ${customer.name} (opens in a new tab)`} className={cn("inline-flex items-center text-xs underline underline-offset-4", TOUCH)}>View</a>
                <Button size="sm" variant="outline" disabled={pending} aria-label={`Link ${guestName} to ${customerLabel(customer)}`} onClick={() => void choose(customer)}>Link</Button>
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
  const write = useGuestLinks();
  const [finding, setFinding] = useState(false);
  const choose = useRef<HTMLButtonElement>(null);
  const focusChoose = useRef(false);
  const linked = data?.customer ?? null;
  // After Unlink the Unlink button is gone: focus Choose customer, which takes its place.
  useEffect(() => {
    if (!linked && focusChoose.current) { focusChoose.current = false; choose.current?.focus(); }
  }, [linked]);
  if (data === undefined) return <Spinner label="Loading customer" />;
  if (data === null) return null;
  const state = data.state;
  const linkTo = (customer: { _id: Id<"customers">; name: string; contact?: MaskedContact }) =>
    write.link("card", bookingId, customer._id, state, `${guest.name} linked to ${customer.contact ? customerLabel({ name: customer.name, contact: customer.contact }) : customer.name}.`);
  async function unlink() {
    if (!linked) return;
    focusChoose.current = true;
    if (await write.unlink("card", bookingId, state, `${guest.name} unlinked from ${customerLabel(linked)}.`)) focusChoose.current = false;
  }
  return (
    <div className="grid gap-2 text-sm">
      {linked ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="grid min-w-0 flex-1">
            <span className="font-medium [overflow-wrap:anywhere]">{linked.name}{linked.mergedInto ? " (merged)" : ""}</span>
            <span className="text-xs text-muted-foreground">
              {contactLabel(linked.contact)}{data.link ? ` · ${linkSourceText(data.link)} ${staffDateTime(data.link.at)}` : ""}
            </span>
          </span>
          <ButtonLink href={customerPath(linked.mergedInto ?? linked._id)} size="sm" variant="outline" aria-label={`View customer ${linked.name}`}>View customer</ButtonLink>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{state.review ? "This guest's contact matches more than one customer." : state.source === "staff" ? "Left unlinked by staff." : "Not linked to a customer."}</span>
          {state.review ? <Link href={REVIEW_PATH} className={cn("rounded-lg", TOUCH)}><Badge variant="muted">Needs review</Badge></Link> : null}
        </div>
      )}
      {!linked ? <CandidateList candidates={data.candidates} guestName={guest.name} disabled={write.busy} onLink={(candidate) => void linkTo(candidate)} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button ref={choose} size="sm" variant="outline" disabled={write.busy} onClick={() => setFinding(true)}>{linked ? "Change customer…" : "Choose customer…"}</Button>
        {linked ? <Button size="sm" variant="ghost" disabled={write.busy} aria-label={`Unlink ${guest.name} from ${linked.name}`} onClick={() => void unlink()}>Unlink</Button> : null}
        {!linked && state.review ? <Button size="sm" variant="ghost" disabled={write.busy} onClick={() => void write.unlink("card", bookingId, state, `${guest.name} left unlinked.`)}>Leave unlinked</Button> : null}
      </div>
      <RowError text={write.errorFor("card")} />
      <FindCustomerDialog open={finding} guest={guest} onClose={() => setFinding(false)} onLink={linkTo} />
      <Toast {...write.toast} />
    </div>
  );
}
