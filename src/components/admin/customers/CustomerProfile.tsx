"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { customerContactHint } from "convex/shared/phone";
import { ChevronLeft, CreditCard, Pencil, Phone } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { EmptyState, pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/components/admin/labels";
import { CheckoutBackendProvider, useCheckoutBackend, type CustomerDetail, type CustomerId } from "@/components/checkout/backend";
import { orderPath } from "@/components/checkout/checkout-source";
import { convexCheckoutBackend } from "@/components/checkout/convex-backend";
import { CustomerHistory, CustomerOrders, EditCustomer, MergeCustomer, MergeProgress, useCustomerWrite } from "@/components/checkout/CustomerDetails";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MoreMenu } from "@/components/ui/more-menu";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { useIsMobile } from "@/hooks/use-mobile";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { staffDate } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { customerPath, initials } from "./customer-ui";

const CARD = "grid content-start gap-3 rounded-xl border border-border bg-card p-4 sm:p-6";

/** A customer's page: who they are, their money, orders, notes and change history. */
export function CustomerProfile({ customerId }: { customerId: string }) {
  return (
    <CheckoutBackendProvider backend={convexCheckoutBackend}>
      <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 pt-4 sm:px-6 sm:pb-6">
        <InlineErrorBoundary message="Couldn't load this customer. Check the link, then try again.">
          <ProfileLoader customerId={customerId as CustomerId} />
        </InlineErrorBoundary>
      </div>
    </CheckoutBackendProvider>
  );
}

function ProfileLoader({ customerId }: { customerId: CustomerId }) {
  const profile = useCheckoutBackend().useCustomer(customerId);
  if (profile === undefined) return <><Breadcrumb /><SkeletonRows label="Loading customer" rows={5} /></>;
  if (profile === null) return <><Breadcrumb /><EmptyState action={<ButtonLink href="/admin/customers" variant="outline">Back to customers</ButtonLink>}>Customer not found. It may have been removed.</EmptyState></>;
  return <Profile profile={profile} />;
}

function Breadcrumb({ name }: { name?: string }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <li>
          <Link href="/admin/customers" className="inline-flex min-h-11 items-center gap-1 rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-0">
            <ChevronLeft aria-hidden className="size-4 sm:hidden" /> Customers
          </Link>
        </li>
        {name ? <><li aria-hidden className="max-sm:hidden">/</li><li aria-current="page" className="truncate text-foreground max-sm:hidden">{name}</li></> : null}
      </ol>
    </nav>
  );
}

function Profile({ profile }: { profile: CustomerDetail }) {
  const router = useRouter();
  const actions = useCheckoutBackend().useActions();
  const phoneLayout = useIsMobile();
  const contactId = useId();
  const { pending, error, notice, setError, write } = useCustomerWrite();
  const [dialog, setDialog] = useState<"edit" | "merge" | null>(null);
  const [revealed, setRevealed] = useState(false);
  const merged = Boolean(profile.mergedInto);
  const money = useQuery(api.pos.customers.customerMoney, merged ? "skip" : { customerId: profile._id });
  // Archived and merged customers can't be linked to a new bill, so they get no checkout action.
  const canCheckout = !merged && !profile.archivedAt;
  const checkoutHref = money?.openOrderId ? orderPath(money.openOrderId) : "/admin/checkout";
  const hasContact = Boolean(profile.phone || profile.email);

  const finish = async (task: () => Promise<unknown>, success: string) => { if (await write(task, success)) setDialog(null); };
  const openDialog = (next: "edit" | "merge") => { setError(""); setDialog(next); };
  const toggleArchived = () => void write(
    () => actions.setCustomerArchived({ customerId: profile._id, expectedRevision: profile.revision, archived: !profile.archivedAt }),
    profile.archivedAt ? "Customer restored." : "Customer archived.",
  );
  function contact() {
    setRevealed(true);
    document.getElementById(contactId)?.scrollIntoView({ block: "center" });
  }

  return (
    <>
      <Breadcrumb name={profile.name} />
      <header className={cn(CARD, "relative grid-cols-[auto_minmax(0,1fr)] items-start gap-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]")} aria-busy={pending}>
        <span aria-hidden className="grid size-14 place-items-center rounded-full bg-muted text-lg font-semibold sm:size-20 sm:text-2xl">{initials(profile.name)}</span>
        <div className="grid min-w-0 gap-1 max-sm:pr-10">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-semibold [overflow-wrap:anywhere]">{profile.name}</h2>
            {merged ? <Badge variant="muted">Merged</Badge> : profile.archivedAt ? <Badge variant="muted">Archived</Badge> : null}
          </div>
          <div id={contactId} aria-live="polite" className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
            {revealed ? <>
              {profile.phone ? <a href={`tel:${profile.phone}`} className="inline-flex min-h-11 items-center text-foreground underline underline-offset-4 [overflow-wrap:anywhere] sm:min-h-0">{profile.phone}</a> : null}
              {profile.email ? <a href={`mailto:${profile.email}`} className="inline-flex min-h-11 items-center text-foreground underline underline-offset-4 [overflow-wrap:anywhere] sm:min-h-0">{profile.email}</a> : null}
            </> : <span>{customerContactHint(profile.phone, profile.email)}</span>}
            {hasContact ? (
              <Button variant="link" className="h-auto min-h-11 p-0 sm:min-h-0" aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
                {revealed ? "Hide contact" : "Show contact"}
              </Button>
            ) : null}
          </div>
        </div>
        {merged ? null : (
          <div className="flex flex-wrap items-center gap-2 max-sm:contents sm:justify-end">
            <Button variant="outline" className="max-sm:hidden" disabled={pending} onClick={() => openDialog("edit")}><Pencil aria-hidden className="size-4" /> Edit profile</Button>
            {canCheckout ? <ButtonLink href={checkoutHref} className="max-sm:hidden"><CreditCard aria-hidden className="size-4" /> Open checkout</ButtonLink> : null}
            <MoreMenu
              label="More customer actions"
              disabled={pending}
              className="max-sm:absolute max-sm:top-2 max-sm:right-2"
              items={[
                { label: "Edit profile", hidden: !phoneLayout, onSelect: () => openDialog("edit") },
                { label: profile.archivedAt ? "Restore customer" : "Archive customer", onSelect: toggleArchived },
                { label: "Merge duplicate…", onSelect: () => openDialog("merge") },
              ]}
            />
          </div>
        )}
      </header>

      {notice ? <p role="status" className="text-sm">{notice}</p> : null}
      {error && !dialog ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <MergeProgress profile={profile} pending={pending} onResume={() => void write(() => actions.resumeCustomerMerge({ sourceId: profile._id }), "Merge progress refreshed.")} />
      {profile.mergedInto ? (
        <section className={CARD}>
          <p className="text-sm">This profile was merged into another customer. Its details and history stay here.</p>
          <ButtonLink href={customerPath(profile.mergedInto)} className="justify-self-start">Open kept customer</ButtonLink>
        </section>
      ) : (
        <InlineErrorBoundary resetKey={profile._id} message="Couldn't load money for this customer. Try again.">
          <Money money={money} />
        </InlineErrorBoundary>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <section className={cn(CARD, "lg:col-span-2")}>
          <InlineErrorBoundary resetKey={profile._id} message="Couldn't load customer orders. Try again.">
            <CustomerOrders customerId={profile._id} onOpenOrder={(id) => router.push(orderPath(id))} />
          </InlineErrorBoundary>
        </section>
        <Section title="Notes">
          <p className={cn("text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", !profile.notes && "text-muted-foreground")}>{profile.notes || "No notes yet."}</p>
          {merged ? null : <Button variant="link" className="h-auto min-h-11 justify-self-start p-0 sm:min-h-0" onClick={() => openDialog("edit")}>{profile.notes ? "Edit notes" : "Add notes"}</Button>}
        </Section>
      </div>

      <Section title="Duplicates & history">
        {merged ? null : <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 text-sm text-muted-foreground">Same person saved twice? Merge moves this customer’s orders onto the profile you keep.</p>
          <Button variant="outline" disabled={pending} onClick={() => openDialog("merge")}>Merge duplicate…</Button>
        </div>}
        <InlineErrorBoundary resetKey={profile._id} message="Couldn't load customer history. Try again.">
          <CustomerHistory customerId={profile._id} />
        </InlineErrorBoundary>
      </Section>

      {!merged && (hasContact || canCheckout) ? (
        <StickyActionBar className="flex-nowrap sm:hidden">
          {hasContact ? <Button variant="outline" className="min-h-11 flex-1" onClick={contact}><Phone aria-hidden className="size-4" /> Contact</Button> : null}
          {canCheckout ? <ButtonLink href={checkoutHref} className="min-h-11 flex-1"><CreditCard aria-hidden className="size-4" /> Open checkout</ButtonLink> : null}
        </StickyActionBar>
      ) : null}

      <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open && !pending) setDialog(null); }}>
        <DialogContent panel={dialog === "merge"}>
          <DialogHeader>
            <DialogTitle>{dialog === "merge" ? "Merge duplicate" : "Edit profile"}</DialogTitle>
            <DialogDescription>{dialog === "merge" ? "Keep one profile. This one is archived and its orders move to the one you keep." : "Issued receipts keep the details they were issued with."}</DialogDescription>
          </DialogHeader>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {dialog === "edit" ? <EditCustomer profile={profile} pending={pending} onSave={(form, expectedRevision) => finish(() => actions.updateCustomer({ customerId: profile._id, expectedRevision, ...form }), "Customer saved.")} /> : null}
          {dialog === "merge" ? <MergeCustomer source={profile} pending={pending} onMerge={(args) => finish(() => actions.mergeCustomers(args), "Merge started. Progress shows below.")} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn(CARD, className)}>
      <h3 id={id} className="text-lg font-semibold">{title}</h3>
      {children}
    </section>
  );
}

type MoneyView = FunctionReturnType<typeof api.pos.customers.customerMoney>;

function Money({ money }: { money: MoneyView | undefined }) {
  return (
    <Section title="Money">
      {money === undefined ? <SkeletonRows label="Loading money" rows={1} /> : <>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <MoneyItem label="POS spend" value={formatMoney(money.posSpend)} hint={money.lastPaidAt === null ? "No paid orders" : `${pluralize(money.paidOrders, "paid order")} · last ${staffDate(money.lastPaidAt)}`} />
          <MoneyItem label="Unpaid orders" value={formatMoney(money.unpaidTotal)} hint={money.unpaidOrders ? pluralize(money.unpaidOrders, "open bill") : "Nothing due"} warn={money.unpaidTotal > 0} />
          <MoneyItem label="Voucher balance" value={formatMoney(money.voucherBalance)} hint="Active vouchers" />
        </dl>
        <p className="text-xs text-muted-foreground">
          POS spend is paid Checkout orders, net of refunds. Stays paid outside Checkout aren’t included.
          {money.complete ? "" : " Only the latest 200 orders and vouchers are counted."}
        </p>
      </>}
    </Section>
  );
}

function MoneyItem({ label, value, hint, warn = false }: { label: string; value: string; hint: string; warn?: boolean }) {
  return (
    <div className="grid min-w-0 gap-1 rounded-lg border border-border p-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cn("text-xl font-semibold tabular-nums sm:text-2xl", warn && "text-amber-700 dark:text-amber-400")}>{value}</dd>
      <dd className="text-xs text-muted-foreground">{hint}</dd>
    </div>
  );
}
