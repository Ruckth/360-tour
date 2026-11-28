"use client";

import { useDeferredValue, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { customerPhoneError } from "convex/shared/phone";
import { useCheckoutBackend, type Customer, type CustomerId, type NewCustomer } from "./backend";
import { InlineErrorBoundary } from "./ErrorBoundary";

/** The result of Add and link: an error to show, and the profile's id once it was saved (even if linking failed). */
export type CreateOutcome = { customerId: CustomerId | undefined; error: string | null };
/** Uses an existing customer (Checkout links it). Resolves to an error message, or null once done (the form then closes). */
export type PickFn = (customerId: CustomerId) => Promise<string | null>;
export type CreateFn = (details: NewCustomer, saved?: CustomerId) => Promise<CreateOutcome>;
export type SavedCustomer = { customerId: CustomerId; name: string };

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
  onOpenArchived,
  description = "Saved as a reusable profile and linked to this order.",
  submitLabel = "Add and link",
}: {
  initial: NewCustomer;
  onCancel: () => void;
  onPick: PickFn;
  onCreate: CreateFn;
  onSaved?: (customer: SavedCustomer) => void;
  /** Also offers archived customers with this contact, to open and restore instead. */
  onOpenArchived?: (id: CustomerId) => void;
  description?: string;
  submitLabel?: string;
}) {
  const [form, setForm] = useState(initial);
  const [savedId, setSavedId] = useState<CustomerId | undefined>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // Set synchronously, so a double tap can't send a second create before the first re-renders.
  const busy = useRef(false);
  const contact = useDeferredValue((form.phone ?? "").replace(/\D/g, "").length >= 4 ? form.phone ?? "" : (form.email ?? "").includes("@") ? form.email ?? "" : "");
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
      const details = { name: form.name, phone: form.phone?.trim() || undefined, email: form.email?.trim() || undefined };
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
      {/* After saving, the new profile itself would match; it isn't offered as a duplicate. */}
      {savedId ? null : (
        <InlineErrorBoundary resetKey={contact} message="Couldn't check for an existing customer with this contact. You can still add the new customer.">
          <ContactMatches contact={contact} disabled={pending} onPick={(id) => void attempt(() => onPick(id))} />
          {onOpenArchived && contact ? <ArchivedMatches query={contact} disabled={pending} onOpen={onOpenArchived} /> : null}
        </InlineErrorBoundary>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>Back</Button>
        <Button type="submit" disabled={pending || !form.name.trim()}>
          {pending ? <Spinner label="Saving customer" className="text-current" /> : null}
          {savedId ? "Link customer" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

function ContactMatches({ contact, disabled, onPick }: { contact: string; disabled: boolean; onPick: (id: CustomerId) => void }) {
  const { results: matches, status, loadMore } = useCheckoutBackend().useCustomerPage(contact, false);
  if (!contact || (!matches.length && status === "Exhausted")) return null;
  return (
    <div className="grid gap-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm dark:border-amber-400/40 dark:bg-amber-400/10">
      <p className="px-1 text-xs font-medium">Already a customer with this contact?</p>
      {status === "LoadingFirstPage" ? <Spinner label="Checking existing customers" /> : null}
      {matches.map((customer) => (
        <button key={customer._id} type="button" disabled={disabled} onClick={() => onPick(customer._id)} className="rounded-md px-2 py-1.5 text-left hover:bg-amber-100 disabled:opacity-60 dark:hover:bg-amber-400/20">
          <CustomerLabel customer={customer} />
        </button>
      ))}
      {status === "CanLoadMore" || status === "LoadingMore" ? <Button type="button" variant="outline" disabled={disabled || status === "LoadingMore"} onClick={() => loadMore(20)}>Load more contact matches</Button> : null}
    </div>
  );
}

export function ArchivedMatches({ query, disabled, onOpen }: { query: string; disabled: boolean; onOpen: (id: CustomerId) => void }) {
  const { results } = useCheckoutBackend().useCustomerPage(query, true);
  if (!results.length) return null;
  return (
    <ul className="grid gap-1" aria-label="Archived customers">
      {results.slice(0, 5).map((customer) => (
        <li key={customer._id}>
          <button type="button" disabled={disabled} onClick={() => onOpen(customer._id)} className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted disabled:opacity-60">
            <CustomerLabel customer={customer} />
            <span className="shrink-0 text-xs text-muted-foreground">Archived · Restore…</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function CustomerLabel({ customer }: { customer: Pick<Customer, "name" | "phone" | "email"> }) {
  return (
    <span className="min-w-0">
      <span className="block truncate text-sm font-semibold">{customer.name}</span>
      <span className="block truncate text-xs text-muted-foreground">{[customer.phone, customer.email].filter(Boolean).join(" · ") || "No contact details"}</span>
    </span>
  );
}
