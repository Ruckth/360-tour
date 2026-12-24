import { useDeferredValue, useRef, useState, type ComponentType, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { customerPhoneError, looksLikePhone, type MaskedContact } from "convex/shared/phone";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import type { Customer, CustomerId, NewCustomer } from "./types";
import { useCustomerPage } from "./customer-page";
import { InlineErrorBoundary } from "./ErrorBoundary";

/** The result of Add and link: an error to show, and the profile's id once it was saved (even if linking failed). */
export type CreateOutcome = { customerId: CustomerId | undefined; error: string | null };
/** Uses an existing customer (Checkout links it). Resolves to an error message, or null once done (the form then closes). */
export type PickFn = (customerId: CustomerId) => Promise<string | null>;
export type CreateFn = (details: NewCustomer, saved?: CustomerId) => Promise<CreateOutcome>;
export type SavedCustomer = { customerId: CustomerId; name: string };
/**
 * Suggestions for the typed contact: `phone` as typed digits (at least seven) and `email` (text@text),
 * each "" when not typed. `onPick` uses a match instead of adding a new profile.
 */
export type MatchesProps = { phone: string; email: string; disabled: boolean; onPick: (id: CustomerId) => void };

/** Starts the form from a search: digits fill Phone, an @ fills Email, anything else Name. */
export function customerFromQuery(query: string): NewCustomer {
  const typed = query.trim();
  if (looksLikePhone(typed)) return { name: "", phone: typed, email: "" };
  if (typed.includes("@")) return { name: "", phone: "", email: typed };
  return { name: typed, phone: "", email: "" };
}

/**
 * A new profile. Existing customers with the same phone or email are offered first, so nobody is
 * added twice by accident. Stays open, with what was typed, until the profile is saved and linked.
 * Once saved, a retry only links it, and the details are locked to what was saved.
 */
export function CustomerForm({
  initial,
  onCancel,
  onPick,
  onCreate,
  onSaved,
  Matches = ContactMatches,
  withNotes = false,
  description = "Saved as a reusable profile and linked to this order.",
  submitLabel = "Add and link",
  cancelLabel = "Back",
}: {
  initial: NewCustomer;
  onCancel: () => void;
  onPick: PickFn;
  onCreate: CreateFn;
  onSaved?: (customer: SavedCustomer) => void;
  Matches?: ComponentType<MatchesProps>;
  /** Notes are for managers; Checkout's cashiers can't add them. */
  withNotes?: boolean;
  description?: string;
  submitLabel?: string;
  cancelLabel?: string;
}) {
  const [form, setForm] = useState(initial);
  const [savedId, setSavedId] = useState<CustomerId | undefined>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // Set synchronously, so a double tap can't send a second create before the first re-renders.
  const busy = useRef(false);
  // Phone matches the stored digits however it was typed ("081.234.5678"); phone and email are both checked.
  const digits = (form.phone ?? "").replace(/\D/g, "");
  const typedEmail = (form.email ?? "").trim();
  // Seven or more: fewer digits would be a phone-ending search, matching customers who share the last digits.
  const phone = useDeferredValue(digits.length >= 7 ? digits : "");
  const email = useDeferredValue(/.+@.+/.test(typedEmail) ? typedEmail : "");
  const set = (key: keyof NewCustomer) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  async function attempt(task: () => Promise<string | null>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    const failed = await task();
    busy.current = false;
    // On success the dialog closes; nothing to update.
    if (failed) {
      setError(failed);
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.name.trim()) return;
    const phoneError = !savedId ? customerPhoneError(form.phone) : undefined;
    if (phoneError) {
      setError(phoneError);
      return;
    }
    void attempt(async () => {
      const details = { name: form.name, phone: form.phone?.trim() || undefined, email: form.email?.trim() || undefined, ...(withNotes && form.notes?.trim() ? { notes: form.notes } : {}) };
      const { customerId, error: failed } = await onCreate(details, savedId);
      if (failed && customerId && !savedId) {
        setSavedId(customerId);
        onSaved?.({ customerId, name: details.name.trim() });
      }
      return failed;
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4" aria-busy={pending}>
      <DialogHeader>
        <DialogTitle>New customer</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="customer-name">Name</Label>
        <Input id="customer-name" value={form.name} onChange={set("name")} maxLength={120} required autoFocus readOnly={Boolean(savedId)} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="customer-phone">Phone (optional)</Label>
        <Input id="customer-phone" type="tel" value={form.phone ?? ""} onChange={set("phone")} maxLength={40} readOnly={Boolean(savedId)} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="customer-email">Email (optional)</Label>
        <Input id="customer-email" type="email" value={form.email ?? ""} onChange={set("email")} maxLength={200} readOnly={Boolean(savedId)} />
      </div>
      {withNotes ? (
        <div className="grid gap-2">
          <Label htmlFor="customer-notes">Notes (optional)</Label>
          <Textarea id="customer-notes" value={form.notes ?? ""} onChange={set("notes")} maxLength={1000} readOnly={Boolean(savedId)} />
        </div>
      ) : null}
      {/* After saving, the new profile itself would match; it isn't offered as a duplicate. */}
      {savedId ? null : (
        <InlineErrorBoundary resetKey={`${phone}|${email}`} message="Couldn't check for an existing customer with this contact. You can still add the new customer.">
          {phone || email ? <Matches phone={phone} email={email} disabled={pending} onPick={(id) => void attempt(() => onPick(id))} /> : null}
        </InlineErrorBoundary>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>{cancelLabel}</Button>
        <Button type="submit" disabled={pending || !form.name.trim()}>
          {pending ? <Spinner label="Saving customer" className="text-current" /> : null}
          {savedId ? "Link customer" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** An exact email lookup that can never match: the page hook has no skip, and this stands in for the contact not typed. */
const NO_MATCH = "@none";

/** Rendered only once there is a phone or email to match, so it never lists every customer. */
function ContactMatches({ phone, email, disabled, onPick }: MatchesProps) {
  const pages = [useCustomerPage(phone || NO_MATCH, false), useCustomerPage(email || NO_MATCH, false)];
  const matches = [...new Map(pages.flatMap((page) => page.results).map((customer) => [customer._id, customer])).values()];
  const loading = pages.some((page) => page.status === "LoadingFirstPage");
  const more = pages.filter((page) => page.status === "CanLoadMore" || page.status === "LoadingMore");
  if (!matches.length && !loading && !more.length) return null;
  return (
    <div className="grid gap-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm dark:border-amber-400/40 dark:bg-amber-400/10">
      <p className="px-1 text-xs font-medium">Already a customer with this contact?</p>
      {loading ? <Spinner label="Checking existing customers" /> : null}
      {matches.map((customer) => (
        <button key={customer._id} type="button" disabled={disabled} onClick={() => onPick(customer._id)} className="rounded-md px-2 py-1.5 text-left hover:bg-amber-100 disabled:opacity-60 dark:hover:bg-amber-400/20">
          <CustomerLabel customer={customer} />
        </button>
      ))}
      {more.length ? <Button type="button" variant="outline" disabled={disabled || more.some((page) => page.status === "LoadingMore")} onClick={() => more.forEach((page) => page.loadMore(20))}>Load more contact matches</Button> : null}
    </div>
  );
}

/** Archived name pages are filtered after reading and can be empty, so more can be asked for. */
export function ArchivedMatches({ query, disabled, onOpen }: { query: string; disabled: boolean; onOpen: (id: CustomerId) => void }) {
  const { results, status, loadMore } = useCustomerPage(query, true);
  const more = status === "CanLoadMore" || status === "LoadingMore";
  if (!results.length && !more) return status === "Exhausted" ? <p className="px-3 text-sm text-muted-foreground">No archived matches</p> : null;
  return (
    <>
    <ul className="grid max-h-60 gap-1 overflow-y-auto" aria-label="Archived customers">
      {results.map((customer) => (
        <li key={customer._id}>
          <button type="button" disabled={disabled} onClick={() => onOpen(customer._id)} className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted disabled:opacity-60">
            <CustomerLabel customer={customer} />
            <span className="shrink-0 text-xs text-muted-foreground">Archived · Restore…</span>
          </button>
        </li>
      ))}
    </ul>
    {more ? <Button type="button" variant="outline" disabled={disabled || status === "LoadingMore"} onClick={() => loadMore(20)}>Search more archived</Button> : null}
    </>
  );
}

type ContactParts = Pick<Customer, "phone" | "email"> & { contact?: MaskedContact };

/** A masked contact ("Phone ending 4821") when the search masked it, otherwise the phone and email. */
export function customerContactText(customer: ContactParts, join = " · ") {
  if (customer.contact) return contactLabel(customer.contact);
  return (join ? [customer.phone, customer.email].filter(Boolean).join(join) : customer.phone || customer.email) || "No contact details";
}

export function CustomerLabel({ customer }: { customer: Pick<Customer, "name"> & ContactParts }) {
  return (
    <span className="min-w-0">
      <span className="block truncate text-sm font-semibold">{customer.name}</span>
      <span className="block truncate text-xs text-muted-foreground">{customerContactText(customer)}</span>
    </span>
  );
}
