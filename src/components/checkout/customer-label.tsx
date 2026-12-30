import { looksLikePhone, type MaskedContact } from "convex/shared/phoneText";
import { Button } from "@/components/ui/button";
import { contactLabel } from "@/components/admin/customers/customer-ui";
import type { Customer, CustomerId, NewCustomer } from "./types";
import { useCustomerPage } from "./customer-page";

/** Starts the form from a search: digits fill Phone, an @ fills Email, anything else Name. */
export function customerFromQuery(query: string): NewCustomer {
  const typed = query.trim();
  if (looksLikePhone(typed)) return { name: "", phone: typed, email: "" };
  if (typed.includes("@")) return { name: "", phone: "", email: typed };
  return { name: typed, phone: "", email: "" };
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
