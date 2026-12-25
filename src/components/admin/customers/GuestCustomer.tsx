import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { maskContact, type MaskedContact } from "convex/shared/phone";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from "react";
import { SearchBox, useDebounced } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Toast, useToast } from "@/components/ui/toast";
import { errorText } from "@/shared/format/errors";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { linkSourceText, type LinkState } from "./customer-stays";
import { contactLabel, customerPath, REVIEW_PATH, TOUCH } from "./customer-ui";
import { PageLink } from "./PageLink";
import { TierBadge } from "./TierBadge";

const NewCustomerForm = lazy(() => import("./NewCustomerForm"));

export type Guest = { name: string; phone: string; email: string | null };
type Candidate = { _id: Id<"customers">; name: string; contact: MaskedContact; archived: boolean; mergedInto: Id<"customers"> | null; confirms?: boolean; phoneHint?: string | null };
type LinkedCustomer = FunctionReturnType<typeof api.bookings.guestLinks.linkGuestCustomer>["customer"];
type Toasts = ReturnType<typeof useToast>;
/** `inline: false` keeps the error out of the row (a dialog shows it); `onUndone` runs after a successful Undo. */
type WriteOptions = { inline?: boolean; onUndone?: () => void };

/** Customer links that are real 44px targets on touch screens; wrap long text in a `truncate` span. */
export const LINK_TARGET = cn("inline-flex min-w-0 max-w-full items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH);

/**
 * Why a stay waits for review, in staff words: several possible customers, or one whose phone
 * isn't exactly the guest's (both shown as "+66 …1234", so the difference is visible).
 */
export function reviewReason(candidates: Candidate[], guestPhoneHint: string | null) {
  if (candidates.length > 1) return `${candidates.length} possible customers`;
  const [only] = candidates;
  if (!only) return "The customers it matched were archived or changed. Use Other or new customer…, or leave it unlinked.";
  if (only.confirms) return "1 possible customer";
  return `Phone doesn't match exactly: guest ${guestPhoneHint ?? "phone isn't a single number"}, customer ${only.phoneHint ?? "phone isn't a single number"}`;
}

/** "Ann (…4821)": a customer as a toast names them, with the masked contact that tells namesakes apart. */
export function customerLabel(customer: { name: string; contact: MaskedContact }) {
  const contact = customer.contact.kind === "phone" ? `…${customer.contact.last4}` : customer.contact.kind === "email" ? customer.contact.masked : "";
  return contact ? `${customer.name} (${contact})` : customer.name;
}

/**
 * Every stay link write: one at a time, its error kept beside its stay's row (unless `inline` is
 * false), and its success as a toast with Undo. Undo is the server's: it restores exactly what
 * this change replaced, and only while it is still the stay's latest change. Pass the page's toast to share it.
 */
export function useGuestLinks(shared?: Toasts) {
  const link = useMutation(api.bookings.guestLinks.linkGuestCustomer);
  const unlink = useMutation(api.bookings.guestLinks.unlinkGuestCustomer);
  const undo = useMutation(api.bookings.guestLinks.undoGuestLinkChange);
  const own = useToast();
  const toast = shared ?? own;
  const [pending, setPending] = useState<Id<"bookings"> | null>(null);
  const [error, setError] = useState<{ bookingId: Id<"bookings">; text: string } | null>(null);
  const busy = useRef(false);

  /** Resolves to the error text, or null once done. */
  async function change<R extends { changeId: Id<"recordChanges"> | null }>(bookingId: Id<"bookings">, task: () => Promise<R>, success: (result: R) => string, failure: string, options: WriteOptions) {
    if (busy.current) return "Wait for the last change to finish.";
    busy.current = true;
    setPending(bookingId);
    setError(null);
    try {
      const result = await task();
      const { changeId } = result;
      toast.show(success(result), changeId ? { label: "Undo", run: async () => {
        try { await undo({ bookingId, changeId }); } catch (cause) { throw new Error(errorText(cause, "Couldn't undo this change. Open the stay to check it."), { cause }); }
        options.onUndone?.();
      } } : undefined);
      return null;
    } catch (cause) {
      const text = errorText(cause, failure);
      if (options.inline !== false) setError({ bookingId, text });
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
    errorFor: (bookingId: Id<"bookings">) => (error?.bookingId === bookingId ? error.text : ""),
    /** `success` gets the linked customer (name, masked contact) as the server read it. */
    link: (bookingId: Id<"bookings">, customerId: Id<"customers">, before: LinkState, success: (customer: LinkedCustomer) => string, options: WriteOptions = {}) =>
      change(bookingId, () => link({ bookingId, customerId, expected: before }), (result) => success(result.customer), "Couldn't link this stay. Try again.", options),
    unlink: (bookingId: Id<"bookings">, before: LinkState, success: string, options: WriteOptions = {}) =>
      change(bookingId, () => unlink({ bookingId, expected: before }), () => success, "Couldn't change this stay's customer. Try again.", options),
  };
}

export function RowError({ text }: { text: string }) {
  return text ? <p role="alert" className="text-sm text-destructive">{text}</p> : null;
}

/** One customer to link: name (opens the profile in a new tab), masked contact, and Link. The same row everywhere. */
function CustomerChoice({ customer, guestName, disabled, onLink }: {
  customer: { _id: Id<"customers">; name: string; contact: MaskedContact }; guestName: string; disabled: boolean; onLink: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm">
      <span className="grid min-w-0 flex-1">
        <PageLink target={{ customerId: customer._id }} closed={<span className="truncate font-medium">{customer.name}</span>} off={<a href={customerPath(customer._id)} target="_blank" rel="noreferrer" aria-label={`View ${customer.name} (opens in a new tab)`} className={cn(LINK_TARGET, "font-medium no-underline hover:underline")}>
          <span className="truncate">{customer.name}</span>
        </a>}>
          {href => <a href={href} target="_blank" rel="noreferrer" aria-label={`View ${customer.name} (opens in a new tab)`} className={cn(LINK_TARGET, "font-medium no-underline hover:underline")}>
            <span className="truncate">{customer.name}</span>
          </a>}
        </PageLink>
        <span className="truncate text-xs text-muted-foreground">{contactLabel(customer.contact)}</span>
      </span>
      <Button size="sm" variant="outline" disabled={disabled} aria-label={`Link ${guestName} to ${customerLabel(customer)}`} onClick={onLink}>Link</Button>
    </li>
  );
}

/** Customers the guest's contact matches, each a CustomerChoice. */
export function CandidateList({ candidates, guestName, disabled, onLink }: {
  candidates: Candidate[]; guestName: string; disabled: boolean; onLink: (candidate: Candidate) => void;
}) {
  if (!candidates.length) return null;
  return (
    <ul aria-label={`Customers with ${guestName}'s contact`} className="grid gap-1">
      {candidates.map((candidate) => <CustomerChoice key={candidate._id} customer={candidate} guestName={guestName} disabled={disabled} onLink={() => onLink(candidate)} />)}
    </ul>
  );
}

/** The guest's own contact, masked like the matches, so staff can compare. */
function guestContact(guest: Guest) {
  return [guest.phone ? contactLabel(maskContact(guest.phone, undefined)) : null, guest.email ? contactLabel(maskContact(undefined, guest.email)) : null].filter(Boolean).join(" · ") || "No contact details";
}

/**
 * Find any active customer (the directory's search: masked contact, pages of 10) or add the guest
 * as a new one (with the duplicate check), then link. The link's error shows here, once.
 */
export function FindCustomerDialog({ open, guest, opener, onClose, onLink }: {
  open: boolean; guest: Guest; opener: RefObject<HTMLElement | null>; onClose: () => void; onLink: (customerId: Id<"customers">) => Promise<string | null>;
}) {
  const [creating, setCreating] = useState(false);
  // After a link the page moves focus itself; dismissing (Escape, ✕, Cancel) returns it to the opener.
  const linked = useRef(false);
  const close = () => { setCreating(false); onClose(); };
  const linkAndClose = async (customerId: Id<"customers">) => {
    const failed = await onLink(customerId);
    if (!failed) { linked.current = true; close(); }
    return failed;
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (next) linked.current = false; else close(); }}>
      <DialogContent onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (!linked.current) opener.current?.focus();
        linked.current = false;
      }}>
        {creating ? (
          <Suspense fallback={<><DialogTitle className="sr-only">New customer</DialogTitle><Spinner label="Loading form" /></>}>
            <NewCustomerForm query="" initial={{ name: guest.name, phone: guest.phone, email: guest.email ?? "" }} onCancel={() => setCreating(false)} onLink={linkAndClose} />
          </Suspense>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Choose customer</DialogTitle>
              <DialogDescription>Link the staying guest {guest.name} ({guestContact(guest)}) to a customer profile. The payer at Checkout can be someone else.</DialogDescription>
            </DialogHeader>
            {open ? <CustomerSearch guestName={guest.name} onLink={linkAndClose} /> : null}
            <Button variant="outline" className="justify-self-start" onClick={() => setCreating(true)}>New customer from guest details…</Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

const SEARCH_PAGE = 10;

/** The directory's own search (company-wide, masked contact), so namesakes can be told apart; Previous/Next pages. */
function CustomerSearch({ guestName, onLink }: { guestName: string; onLink: (customerId: Id<"customers">) => Promise<string | null> }) {
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const [paging, setPaging] = useState({ search, cursors: [null] as (string | null)[] });
  // A new search starts at page one.
  if (paging.search !== search) setPaging({ search, cursors: [null] });
  const cursors = paging.cursors;
  const results = useQuery(api.pos.customers.listCustomers, search.length >= 2 ? { query: search, archived: false, paginationOpts: { numItems: SEARCH_PAGE, cursor: cursors.at(-1) ?? null } } : "skip");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function choose(customerId: Id<"customers">) {
    setPending(true);
    setError("");
    setError((await onLink(customerId)) ?? "");
    setPending(false);
  }
  const hasNext = Boolean(results && !results.isDone && results.continueCursor);
  return (
    <div className="grid gap-2">
      <SearchBox value={query} onChange={setQuery} label="Name, phone or email" maxLength={200} />
      <RowError text={error} />
      {search.length < 2 ? <p className="text-xs text-muted-foreground">Type at least 2 characters to search.</p>
        : results === undefined ? <Spinner label="Searching customers" />
        : results.page.length === 0 && cursors.length === 1 ? <p className="text-sm text-muted-foreground">No active customers match “{search}”.</p>
        : (
          <ul className="grid max-h-72 gap-1 overflow-y-auto">
            {results.page.map((customer) => <CustomerChoice key={customer._id} customer={customer} guestName={guestName} disabled={pending} onLink={() => void choose(customer._id)} />)}
          </ul>
        )}
      {hasNext ? <p className="text-xs text-muted-foreground">More customers match. Use Next, or type more of the name, phone or email.</p> : null}
      {cursors.length > 1 || hasNext ? (
        <nav aria-label="Customer search pages" className="flex justify-end gap-2">
          <Button size="sm" variant="outline" disabled={cursors.length === 1} onClick={() => setPaging({ search, cursors: cursors.slice(0, -1) })}><ChevronLeft aria-hidden className="size-4" /> Previous</Button>
          <Button size="sm" variant="outline" disabled={!hasNext} onClick={() => setPaging({ search, cursors: [...cursors, results!.continueCursor] })}>Next <ChevronRight aria-hidden className="size-4" /></Button>
        </nav>
      ) : null}
    </div>
  );
}

/**
 * The booking detail's Customer card, for company-wide staff: the staying guest's profile with View
 * customer and Unlink, or the contact matches, Choose customer and (under review) Leave unlinked.
 * After any change or its Undo, focus goes to Choose/Change customer, which is always there.
 */
export function BookingGuestCustomer({ bookingId, guest }: { bookingId: Id<"bookings">; guest: Guest }) {
  const data = useQuery(api.bookings.guestLinks.bookingCustomer, { bookingId });
  const write = useGuestLinks();
  const [finding, setFinding] = useState(false);
  const choose = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const stateKey = data ? `${data.state.customerId}|${data.state.source}|${data.state.review}` : "";
  useEffect(() => {
    if (!refocus.current || !stateKey) return;
    refocus.current = false;
    choose.current?.focus();
  }, [stateKey]);
  if (data === undefined) return <Spinner label="Loading customer" />;
  if (data === null) return null;
  const { state } = data;
  const linked = data.customer;
  const onUndone = () => { refocus.current = true; };
  /** Runs a write; on success focus moves once the card shows the new state. */
  const run = async (task: () => Promise<string | null>) => {
    refocus.current = true;
    const failed = await task();
    if (failed) refocus.current = false;
    return failed;
  };
  const linkTo = (customerId: Id<"customers">, inline = true) =>
    run(() => write.link(bookingId, customerId, state, (customer) => `${guest.name} linked to ${customerLabel(customer)}.`, { inline, onUndone }));
  return (
    <div className="grid gap-2 text-sm">
      {linked ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="grid min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium [overflow-wrap:anywhere]">{linked.name}{linked.mergedInto ? " (merged)" : ""}</span>
              <TierBadge tier={linked.tier} />
            </span>
            <span className="text-xs text-muted-foreground">
              {contactLabel(linked.contact)}{data.link ? ` · ${linkSourceText(data.link)} ${staffDateTime(data.link.at)}` : ""}
            </span>
          </span>
          <PageLink target={{ customerId: linked.mergedInto ?? linked._id }} off={<ButtonLink href={customerPath(linked.mergedInto ?? linked._id)} size="sm" variant="outline" aria-label={`View customer ${linked.name}`}>View customer</ButtonLink>}>
            {href => <ButtonLink href={href} size="sm" variant="outline" aria-label={`View customer ${linked.name}`}>View customer</ButtonLink>}
          </PageLink>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{state.review ? reviewReason(data.candidates, data.guestPhoneHint) : state.source === "staff" ? "Left unlinked by staff." : "Not linked to a customer."}</span>
          {state.review ? <Link href={REVIEW_PATH} aria-label="Needs review: open the review queue" className={cn("inline-flex items-center rounded-lg focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}><Badge variant="muted">Needs review</Badge></Link> : null}
        </div>
      )}
      {!linked ? <CandidateList candidates={data.candidates} guestName={guest.name} disabled={write.busy} onLink={(candidate) => void linkTo(candidate._id)} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button ref={choose} size="sm" variant="outline" disabled={write.busy} onClick={() => setFinding(true)}>{linked ? "Change customer…" : "Choose customer…"}</Button>
        {linked ? <Button size="sm" variant="ghost" disabled={write.busy} aria-label={`Unlink ${guest.name} from ${linked.name}`}
          onClick={() => void run(() => write.unlink(bookingId, state, `${guest.name} unlinked from ${customerLabel(linked)}.`, { onUndone }))}>Unlink</Button> : null}
        {!linked && state.review ? <Button size="sm" variant="ghost" disabled={write.busy} aria-label={`Leave ${guest.name} unlinked`}
          onClick={() => void run(() => write.unlink(bookingId, state, `${guest.name} left unlinked.`, { onUndone }))}>Leave unlinked</Button> : null}
      </div>
      <RowError text={write.errorFor(bookingId)} />
      <FindCustomerDialog open={finding} guest={guest} opener={choose} onClose={() => setFinding(false)} onLink={(customerId) => linkTo(customerId, false)} />
      <Toast {...write.toast} />
    </div>
  );
}
