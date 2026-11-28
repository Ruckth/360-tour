"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { CustomerForm, customerFromQuery } from "@/components/checkout/CustomerForm";
import { Spinner } from "@/components/ui/spinner";
import { useRouter } from "@/platform/navigation";
import { errorText } from "@/lib/staff-bookings";
import { customerPath } from "./customer-ui";

/** Checkout's new-customer form, offering existing customers (masked) with the same contact first. */
export default function NewCustomerForm({ query, onCancel }: { query: string; onCancel: () => void }) {
  const router = useRouter();
  const createCustomer = useMutation(api.pos.customers.createCustomer);
  const open = async (id: Id<"customers">) => { router.push(customerPath(id)); return null; };
  return (
    <CustomerForm
        initial={customerFromQuery(query)}
        withNotes
        description="Saved as a reusable profile you can link at Checkout."
        submitLabel="Add customer"
        cancelLabel="Cancel"
        onCancel={onCancel}
        onPick={open}
        Matches={ContactMatches}
        onCreate={async (details) => {
          try {
            const customerId = await createCustomer(details);
            router.push(customerPath(customerId));
            return { customerId, error: null };
          } catch (error) {
            return { customerId: undefined, error: errorText(error, "Couldn't add this customer. Your details are kept; try again.") };
          }
        }}
      />
  );
}

const FIRST = { numItems: 5, cursor: null };

/** Active and archived customers with this exact phone or email, masked as in the directory. */
function ContactMatches({ contact, disabled, onPick }: { contact: string; disabled: boolean; onPick: (id: Id<"customers">) => void }) {
  const active = useQuery(api.pos.customers.listCustomers, { query: contact, archived: false, paginationOpts: FIRST });
  const archived = useQuery(api.pos.customers.listCustomers, { query: contact, archived: true, paginationOpts: FIRST });
  if (active === undefined || archived === undefined) return <Spinner label="Checking existing customers" />;
  const rows = [...active.page, ...archived.page];
  if (!rows.length) return null;
  return (
    <div className="grid gap-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm dark:border-amber-400/40 dark:bg-amber-400/10">
      <p className="px-1 text-xs font-medium">Already a customer with this contact? Choose one to open their profile instead.</p>
      {rows.map((row) => (
        <button key={row._id} type="button" disabled={disabled} onClick={() => onPick(row._id)} className="flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left hover:bg-amber-100 disabled:opacity-60 dark:hover:bg-amber-400/20">
          <span className="min-w-0">
            <span className="block truncate font-semibold">{row.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{row.contactHint}</span>
          </span>
          <span className="shrink-0 text-xs text-muted-foreground">{row.archived ? "Archived · Open to restore" : "Open profile"}</span>
        </button>
      ))}
    </div>
  );
}
