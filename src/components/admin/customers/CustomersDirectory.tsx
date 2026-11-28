"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ChevronLeft, ChevronRight, UserRoundPlus } from "lucide-react";
import { useState } from "react";
import { EmptyState, SearchBox, SkeletonRows, STACKED_TABLE, useDebounced } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/components/admin/labels";
import { CheckoutBackendProvider, useCheckoutBackend, type CustomerId, type NewCustomer } from "@/components/checkout/backend";
import { convexCheckoutBackend } from "@/components/checkout/convex-backend";
import { CustomerForm } from "@/components/checkout/CustomerForm";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { errorText } from "@/lib/staff-bookings";
import { staffDate } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { customerPath, initials } from "./customer-ui";

type Row = FunctionReturnType<typeof api.pos.customers.listCustomers>["page"][number];

const PAGE_SIZE = 20;
const VIEWS = [
  { label: "All", href: "/admin/customers", archived: false },
  { label: "Archived", href: "/admin/customers?view=archived", archived: true },
] as const;

/** The Customers directory: saved views, search, and one page of customers at a time. */
export function CustomersDirectory({ archived }: { archived: boolean }) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const search = useDebounced(query.trim());
  return (
    <CheckoutBackendProvider backend={convexCheckoutBackend}>
      <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <nav aria-label="Saved views" className="flex flex-1 gap-2">
            {VIEWS.map((view) => (
              <Link
                key={view.label}
                href={view.href}
                aria-current={view.archived === archived ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring sm:min-h-9",
                  view.archived === archived ? "border-transparent bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted",
                )}
              >
                {view.label}
              </Link>
            ))}
          </nav>
          <Button className="min-h-11 sm:min-h-9" onClick={() => setCreating(true)}>
            <UserRoundPlus aria-hidden className="size-4" /> New customer
          </Button>
        </div>
        <SearchBox value={query} onChange={setQuery} label="Name, phone or email" maxLength={200} className="min-w-0" />
        <section aria-label={archived ? "Archived customers" : "Customers"} className="overflow-hidden rounded-xl border border-border bg-card">
          <InlineErrorBoundary resetKey={`${archived}:${search}`} message="Couldn't load customers. Check your connection and try again.">
            <CustomerTable key={`${archived}:${search}`} query={search} archived={archived} />
          </InlineErrorBoundary>
        </section>
        <Dialog open={creating} onOpenChange={setCreating}>
          <DialogContent>{creating ? <NewCustomerForm query={query.trim()} onCancel={() => setCreating(false)} /> : null}</DialogContent>
        </Dialog>
      </div>
    </CheckoutBackendProvider>
  );
}

/** Previous and Next keep a stack of cursors; a new search or view starts again at the first page. */
function CustomerTable({ query, archived }: { query: string; archived: boolean }) {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const result = useQuery(api.pos.customers.listCustomers, { query, archived, paginationOpts: { numItems: PAGE_SIZE, cursor: cursors.at(-1) ?? null } });
  if (result === undefined) return <SkeletonRows label="Loading customers" rows={6} />;
  if (result.page.length === 0 && cursors.length === 1) {
    return <EmptyState>{query ? `No customers match “${query}”.` : archived ? "No archived customers." : "No customers yet. Add one with New customer, or link one at Checkout."}</EmptyState>;
  }
  const hasNext = !result.isDone && Boolean(result.continueCursor);
  return (
    <>
      <table className={STACKED_TABLE.table}>
        <thead className={STACKED_TABLE.head}>
          <tr>
            <th scope="col" className={STACKED_TABLE.th}>Customer</th>
            <th scope="col" className={STACKED_TABLE.th}>Last activity</th>
            <th scope="col" className={cn(STACKED_TABLE.th, "lg:text-right")}>POS spend</th>
          </tr>
        </thead>
        <tbody className={STACKED_TABLE.body}>
          {result.page.map((row) => <CustomerRow key={row._id} row={row} />)}
        </tbody>
      </table>
      {cursors.length > 1 || hasNext ? (
        <nav aria-label="Customer pages" className="flex justify-end gap-2 border-t border-border p-3">
          <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={cursors.length === 1} onClick={() => setCursors(cursors.slice(0, -1))}>
            <ChevronLeft aria-hidden className="size-4" /> Previous
          </Button>
          <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={!hasNext} onClick={() => setCursors([...cursors, result.continueCursor])}>
            Next <ChevronRight aria-hidden className="size-4" />
          </Button>
        </nav>
      ) : null}
    </>
  );
}

function CustomerRow({ row }: { row: Row }) {
  return (
    <tr className={STACKED_TABLE.row}>
      <td className={STACKED_TABLE.cell}>
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-semibold">{initials(row.name)}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={customerPath(row._id)} className="font-semibold [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">{row.name}</Link>
              {row.mergedInto ? <Badge variant="muted">Merged</Badge> : null}
            </div>
            <p className="text-sm text-muted-foreground">{row.contactHint}</p>
            {row.mergedInto ? <Link href={customerPath(row.mergedInto)} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 sm:min-h-0">Open kept customer</Link> : null}
          </div>
        </div>
      </td>
      {/* Merged orders moved to the kept customer, so a merged profile has nothing to show here. */}
      {row.mergedInto ? <><td className={cn(STACKED_TABLE.cell, "max-lg:hidden")}>—</td><td className={cn(STACKED_TABLE.cell, "max-lg:hidden lg:text-right")}>—</td></> : <RowMoney customerId={row._id} />}
    </tr>
  );
}

function RowMoney({ customerId }: { customerId: CustomerId }) {
  const money = useQuery(api.pos.customers.customerMoney, { customerId });
  const loading = <span className="text-muted-foreground">…<span className="sr-only">Loading</span></span>;
  return (
    <>
      <td data-label="Last activity" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled)}>
        {money === undefined ? loading : money.lastPaidAt === null ? <span className="text-muted-foreground">No orders</span> : staffDate(money.lastPaidAt)}
      </td>
      <td data-label="POS spend" className={cn(STACKED_TABLE.cell, STACKED_TABLE.labelled, "tabular-nums lg:text-right")}>
        {money === undefined ? loading : formatMoney(money.posSpend)}
      </td>
    </>
  );
}

/** Checkout's form: offers active and archived customers with the same contact before adding one. */
function NewCustomerForm({ query, onCancel }: { query: string; onCancel: () => void }) {
  const router = useRouter();
  const actions = useCheckoutBackend().useActions();
  const open = async (id: CustomerId) => { router.push(customerPath(id)); return null; };
  const initial: NewCustomer = /^[+\d\s()-]+$/.test(query) ? { name: "", phone: query, email: "" } : query.includes("@") ? { name: "", phone: "", email: query } : { name: query, phone: "", email: "" };
  return (
    <CustomerForm
      initial={initial}
      description="Saved as a reusable profile you can link at Checkout."
      submitLabel="Add customer"
      onCancel={onCancel}
      onPick={open}
      onOpenArchived={(id) => void open(id)}
      onCreate={async (details) => {
        try {
          const customerId = await actions.createCustomer(details);
          router.push(customerPath(customerId));
          return { customerId, error: null };
        } catch (error) {
          return { customerId: undefined, error: errorText(error, "Couldn't add this customer. Your details are kept; try again.") };
        }
      }}
    />
  );
}
