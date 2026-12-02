"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { CustomerForm, customerFromQuery, type MatchesProps } from "@/components/checkout/CustomerForm";
import type { NewCustomer } from "@/components/checkout/backend";
import { Spinner } from "@/components/ui/spinner";
import { useRouter } from "@/platform/navigation";
import { errorText } from "@/lib/staff-bookings";
import { contactLabel, customerPath } from "./customer-ui";

/**
 * Checkout's new-customer form, offering existing customers (masked) with the same contact first.
 * Without `onLink`, saving or choosing a match opens that profile. With it (a stay's guest), the new
 * or chosen customer is passed to `onLink` instead; it resolves to an error message or null when done.
 */
export default function NewCustomerForm({ query, initial, onCancel, onLink }: {
  query: string; initial?: NewCustomer; onCancel: () => void;
  /** Links the stay to the new customer, or to a chosen match (a merged match's kept customer). */
  onLink?: (customerId: Id<"customers">) => Promise<string | null>;
}) {
  const router = useRouter();
  const createCustomer = useMutation(api.pos.customers.createCustomer);
  const open = async (id: Id<"customers">) => { router.push(customerPath(id)); return null; };
  return (
    <CustomerForm
        initial={initial ?? customerFromQuery(query)}
        withNotes
        description={onLink ? "Saved as a reusable profile and linked to this stay as its guest." : "Saved as a reusable profile you can link at Checkout."}
        submitLabel={onLink ? "Add and link" : "Add customer"}
        cancelLabel="Cancel"
        onCancel={onCancel}
        onPick={onLink ?? open}
        Matches={onLink ? LinkMatches : ContactMatches}
        onCreate={async (details, saved) => {
          let customerId = saved;
          try {
            customerId ??= await createCustomer(details);
          } catch (error) {
            return { customerId: undefined, error: errorText(error, "Couldn't add this customer. Your details are kept; try again.") };
          }
          if (onLink) return { customerId, error: await onLink(customerId) };
          router.push(customerPath(customerId));
          return { customerId, error: null };
        }}
      />
  );
}

/** The same phone or email's existing customers, kept on screen while a changed contact is checked. */
function useContactMatches(phone: string, email: string) {
  const result = useQuery(api.pos.customers.contactMatches, { phone, email });
  const [shown, setShown] = useState(result);
  if (result !== undefined && result !== shown) setShown(result);
  return { shown, checking: result === undefined };
}

const MATCH_BOX = "grid gap-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm dark:border-amber-400/40 dark:bg-amber-400/10";
const MATCH_ROW = "flex min-h-11 flex-col items-start gap-1 rounded-md px-2 py-1.5 text-left hover:bg-amber-100 disabled:opacity-60 sm:flex-row sm:items-center sm:justify-between sm:gap-3 dark:hover:bg-amber-400/20";

/**
 * Linking a stay: the same contact's active customers (merged ones by their kept customer) to link
 * instead of adding a duplicate. Archived matches aren't offered: they can't be linked.
 */
function LinkMatches({ phone, email, disabled, onPick }: MatchesProps) {
  const { shown, checking } = useContactMatches(phone, email);
  if (shown === undefined) return <Spinner label="Checking existing customers" />;
  // One choice per customer that can be linked: a merged profile stands for its kept customer,
  // unless that one is archived or is already listed itself.
  const listed = new Set(shown.filter((row) => !row.mergedInto && !row.archived).map((row) => row._id));
  const seen = new Set<string>();
  const rows = shown.filter((row) => {
    const target = row.mergedInto ?? row._id;
    if (row.mergedInto ? row.keptArchived || listed.has(row.mergedInto) : row.archived) return false;
    if (seen.has(target)) return false;
    seen.add(target);
    return true;
  });
  if (!rows.length) return null;
  return (
    <div aria-busy={checking} className={MATCH_BOX}>
      <p className="px-1 text-xs font-medium">Already a customer with this contact? Link the stay to them instead.</p>
      {rows.map((row) => (
        <button key={row._id} type="button" disabled={disabled || checking} onClick={() => onPick(row.mergedInto ?? row._id)} className={MATCH_ROW}>
          <span className="min-w-0">
            <span className="block truncate font-semibold">{row.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{contactLabel(row.contact)}</span>
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{row.mergedInto ? "Merged · Link kept customer" : "Link to this customer"}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Active, archived and merged customers with this phone or email, masked as in the directory. The
 * last matches stay on screen while a changed contact is checked.
 */
function ContactMatches({ phone, email, disabled, onPick }: MatchesProps) {
  const { shown, checking } = useContactMatches(phone, email);
  if (shown === undefined) return <Spinner label="Checking existing customers" />;
  if (!shown.length) return null;
  return (
    <div aria-busy={checking} className={MATCH_BOX}>
      <p className="px-1 text-xs font-medium">Already a customer with this contact? Choose one to open their profile instead.</p>
      {shown.map((row) => (
        // While a changed contact is checked, the old matches stay visible but can't be chosen.
        <button key={row._id} type="button" disabled={disabled || checking} onClick={() => onPick(row.mergedInto ?? row._id)} className={MATCH_ROW}>
          <span className="min-w-0">
            <span className="block truncate font-semibold">{row.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{contactLabel(row.contact)}</span>
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{row.mergedInto ? "Merged · Open kept customer" : row.archived ? "Archived · Open to restore" : "Open profile"}</span>
        </button>
      ))}
    </div>
  );
}
