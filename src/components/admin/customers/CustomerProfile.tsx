"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { customerContactHint } from "convex/shared/phone";
import { ChevronLeft, CreditCard, Pencil, Phone, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/components/admin/labels";
import { CheckoutBackendProvider, useCheckoutBackend, type CustomerDetail, type CustomerId } from "@/components/checkout/backend";
import { customerCheckoutPath, orderPath } from "@/components/checkout/checkout-source";
import { convexCheckoutBackend } from "@/components/checkout/convex-backend";
import { CustomerHistory, CustomerOrders, EditCustomer, MergeCustomer, MergeProgress, useCustomerWrite } from "@/components/checkout/CustomerDetails";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MoreMenu } from "@/components/ui/more-menu";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Toast, useToast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { staffDate } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { customerPath, directoryPath, initials, readDirectoryState } from "./customer-ui";

type Money = FunctionReturnType<typeof api.pos.customers.customerMoney>;
type Dialogs = "edit" | "notes" | "merge" | "bills" | null;

const CARD = "grid content-start gap-3 rounded-xl border border-border bg-card p-4 sm:p-6";
const TOUCH = "pointer-coarse:min-h-11";
const TEXT_LINK = cn("inline-flex items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH);

/** A customer's page: who they are, their money, orders, notes and change history. */
export function CustomerProfile({ customerId }: { customerId: string }) {
  return (
    <CheckoutBackendProvider backend={convexCheckoutBackend}>
      <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 pt-4 sm:px-6 sm:pb-6">
        <InlineErrorBoundary
          message="Couldn't load this customer."
          renderFallback={(retry) => <><Breadcrumb /><Failure message="Couldn't load this customer. Check the link, then try again." retry={retry} /></>}
        >
          <ProfileLoader customerId={customerId as CustomerId} />
        </InlineErrorBoundary>
      </div>
    </CheckoutBackendProvider>
  );
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className={cn(CARD, "justify-items-start text-sm")}>
      <p className="text-destructive">{message}</p>
      <Button variant="outline" onClick={retry}>Try again</Button>
    </div>
  );
}

function ProfileLoader({ customerId }: { customerId: CustomerId }) {
  const profile = useCheckoutBackend().useCustomer(customerId);
  if (profile === undefined) return <><Breadcrumb /><SkeletonRows label="Loading customer" rows={5} /></>;
  if (profile === null) return <><Breadcrumb /><EmptyState action={<ButtonLink href={backHref()} variant="outline">Back to customers</ButtonLink>}>Customer not found. It may have been removed.</EmptyState></>;
  return <Profile profile={profile} />;
}

/** Back to the directory view this tab came from. */
const backHref = () => directoryPath(readDirectoryState()?.archived ?? false);

function Breadcrumb({ name }: { name?: string }) {
  const [href] = useState(backHref);
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <li>
          <Link href={href} className={cn("inline-flex items-center gap-1 rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>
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
  // Below 640px the header's Edit button is hidden, so Edit moves into the menu.
  const phone = useIsMobile(640);
  const contactId = useId();
  const toast = useToast();
  const { pending, error, setError, write } = useCustomerWrite();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [revealed, setRevealed] = useState(false);
  const focusContact = useRef(false);
  const keptLink = useRef<HTMLAnchorElement>(null);
  const [justMerged, setJustMerged] = useState(false);
  const merged = Boolean(profile.mergedInto);
  const archived = Boolean(profile.archivedAt) && !merged;
  const hasContact = Boolean(profile.phone || profile.email);

  useEffect(() => {
    if (!revealed || !focusContact.current) return;
    focusContact.current = false;
    document.getElementById(contactId)?.querySelector<HTMLAnchorElement>("a")?.focus();
  }, [revealed, contactId]);
  useEffect(() => { if (justMerged && merged) keptLink.current?.focus(); }, [justMerged, merged]);

  /** Runs one write; success closes the dialog and shows a toast, failure stays where it happened. */
  const run = async (task: () => Promise<unknown>, success: string) => {
    const done = await write(task, success);
    if (done) { setDialog(null); toast.show(success); }
    return done;
  };
  const openDialog = (next: Exclude<Dialogs, null>) => { setError(""); setDialog(next); };
  const setArchived = (value: boolean) => void run(
    () => actions.setCustomerArchived({ customerId: profile._id, expectedRevision: profile.revision, archived: value }),
    value ? "Customer archived." : "Customer restored.",
  );
  function contact() {
    focusContact.current = true;
    setRevealed(true);
    if (revealed) document.getElementById(contactId)?.querySelector<HTMLAnchorElement>("a")?.focus();
  }
  const restore = <Button className={TOUCH} disabled={pending} onClick={() => setArchived(false)}><RotateCcw aria-hidden className="size-4" /> Restore customer</Button>;
  const checkout = <OpenCheckout customerId={profile._id} onChoose={() => openDialog("bills")} />;

  return (
    <>
      <Breadcrumb name={profile.name} />
      <header className={cn(CARD, "relative grid-cols-[auto_minmax(0,1fr)] items-start gap-4 lg:grid-cols-[auto_minmax(0,1fr)_auto]")} aria-busy={pending}>
        <span aria-hidden className="grid size-14 place-items-center rounded-full bg-muted text-lg font-semibold sm:size-20 sm:text-2xl">{initials(profile.name)}</span>
        <div className="grid min-w-0 gap-1 max-sm:pr-10">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-2xl font-semibold [overflow-wrap:anywhere]">{profile.name}</h2>
            {merged ? <Badge variant="muted">Merged</Badge> : archived ? <Badge variant="muted">Archived</Badge> : null}
          </div>
          <div id={contactId} aria-live="polite" className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
            {revealed ? <>
              {profile.phone ? <a href={`tel:${profile.phone}`} className={cn(TEXT_LINK, "text-foreground [overflow-wrap:anywhere]")}>{profile.phone}</a> : null}
              {profile.email ? <a href={`mailto:${profile.email}`} className={cn(TEXT_LINK, "text-foreground [overflow-wrap:anywhere]")}>{profile.email}</a> : null}
            </> : <span>{customerContactHint(profile.phone, profile.email)}</span>}
            {hasContact ? (
              <Button variant="link" className={cn("h-auto p-0", TOUCH)} aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
                {revealed ? "Hide contact" : "Show contact"}
              </Button>
            ) : null}
          </div>
        </div>
        {merged ? null : (
          <div className="col-span-2 flex flex-wrap items-center gap-2 max-sm:contents lg:col-span-1 lg:justify-end">
            <Button variant="outline" className={cn("max-sm:hidden", TOUCH)} disabled={pending} onClick={() => openDialog("edit")}><Pencil aria-hidden className="size-4" /> Edit profile</Button>
            {archived ? <span className="max-sm:hidden">{restore}</span> : <span className="max-sm:hidden">{checkout}</span>}
            <MoreMenu
              label="More customer actions"
              disabled={pending}
              className="max-sm:absolute max-sm:top-2 max-sm:right-2"
              items={[
                { label: "Edit profile", hidden: !phone, onSelect: () => openDialog("edit") },
                { label: archived ? "Restore customer" : "Archive customer", onSelect: () => setArchived(!archived) },
                { label: "Merge into another profile…", onSelect: () => openDialog("merge") },
              ]}
            />
          </div>
        )}
      </header>

      {error && !dialog ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <MergeProgress profile={profile} pending={pending} onResume={() => void run(() => actions.resumeCustomerMerge({ sourceId: profile._id }), "Merge progress refreshed.")} />
      {profile.mergedInto ? (
        <section className={CARD}>
          <p className="text-sm">This profile was merged into another customer. Its details and history stay here.</p>
          <Link ref={keptLink} href={customerPath(profile.mergedInto)} className={cn(buttonVariants(), "justify-self-start", TOUCH)}>Open kept customer</Link>
        </section>
      ) : (
        <InlineErrorBoundary resetKey={profile._id} message="Couldn't load money." renderFallback={(retry) => <Failure message="Couldn't load money for this customer." retry={retry} />}>
          <MoneyCard customerId={profile._id} onChoose={() => openDialog("bills")} />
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
          {merged ? null : <Button variant="link" className={cn("h-auto justify-self-start p-0", TOUCH)} onClick={() => openDialog("notes")}>{profile.notes ? "Edit notes" : "Add notes"}</Button>}
        </Section>
      </div>

      <Section title="Duplicates & history">
        {merged ? null : <div className="flex flex-wrap items-center gap-3">
          <p className="flex-1 text-sm text-muted-foreground">Same person saved twice? Merge archives this profile and moves its orders to the one you keep.</p>
          <Button variant="outline" className={TOUCH} disabled={pending} onClick={() => openDialog("merge")}>Merge into another profile…</Button>
        </div>}
        <History customerId={profile._id} />
      </Section>

      {!merged ? (
        <StickyActionBar className="flex-nowrap sm:hidden">
          {hasContact ? <Button variant="outline" className="min-h-11 flex-1" onClick={contact}><Phone aria-hidden className="size-4" /> Contact</Button> : null}
          <span className="flex flex-1 [&>*]:min-h-11 [&>*]:flex-1">{archived ? restore : checkout}</span>
        </StickyActionBar>
      ) : <div aria-hidden className="h-2 sm:hidden" />}

      <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open && !pending) setDialog(null); }}>
        <DialogContent panel={dialog === "merge"}>
          <DialogHeader>
            <DialogTitle>{dialog === "merge" ? "Merge into another profile" : dialog === "bills" ? "Choose open bill" : "Edit profile"}</DialogTitle>
            <DialogDescription>{dialog === "merge" ? "This profile is archived and its orders move to the profile you keep." : dialog === "bills" ? "This customer has more than one unpaid bill." : "Issued receipts keep the details they were issued with."}</DialogDescription>
          </DialogHeader>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {dialog === "edit" || dialog === "notes" ? <EditCustomer profile={profile} pending={pending} focus={dialog === "notes" ? "notes" : undefined} onCancel={() => setDialog(null)} onSave={async (form, expectedRevision) => { await run(() => actions.updateCustomer({ customerId: profile._id, expectedRevision, ...form }), "Customer saved."); }} /> : null}
          {dialog === "merge" ? <MergeCustomer source={profile} pending={pending} onMerge={async (args) => { if (await run(() => actions.mergeCustomers(args), "Merge started.")) setJustMerged(true); }} /> : null}
          {dialog === "bills" ? <OpenBills customerId={profile._id} /> : null}
        </DialogContent>
      </Dialog>
      <Toast {...toast} />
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

function History({ customerId }: { customerId: CustomerId }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="outline" className={cn("justify-self-start", TOUCH)} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide history" : "Show history"}</Button>
    {open ? (
      <InlineErrorBoundary resetKey={customerId} message="Couldn't load customer history. Try again.">
        <CustomerHistory customerId={customerId} heading="h4" />
      </InlineErrorBoundary>
    ) : null}
  </>;
}

/** Loading → disabled; one open bill → that bill; several → choose; none → a new bill for this customer. */
function OpenCheckout({ customerId, onChoose }: { customerId: CustomerId; onChoose: () => void }) {
  return (
    <InlineErrorBoundary resetKey={customerId} message="" renderFallback={() => <ButtonLink href={customerCheckoutPath(customerId)} className={TOUCH}><CreditCard aria-hidden className="size-4" /> Open checkout</ButtonLink>}>
      <OpenCheckoutButton customerId={customerId} onChoose={onChoose} />
    </InlineErrorBoundary>
  );
}

function OpenCheckoutButton({ customerId, onChoose }: { customerId: CustomerId; onChoose: () => void }) {
  const money = useQuery(api.pos.customers.customerMoney, { customerId });
  const icon = <CreditCard aria-hidden className="size-4" />;
  if (money === undefined) return <Button className={TOUCH} disabled>{icon} Open checkout</Button>;
  if (money.openBillCount > 1) return <Button className={TOUCH} onClick={onChoose}>{icon} Choose open bill ({money.openBillCount})</Button>;
  const href = money.openBills[0] ? orderPath(money.openBills[0]._id) : customerCheckoutPath(customerId);
  return <ButtonLink href={href} className={TOUCH}>{icon} Open checkout</ButtonLink>;
}

function OpenBills({ customerId }: { customerId: CustomerId }) {
  const money = useQuery(api.pos.customers.customerMoney, { customerId });
  if (money === undefined) return <SkeletonRows label="Loading open bills" rows={2} />;
  return (
    <div className="grid gap-2">
      <ul className="grid gap-1">
        {money.openBills.map((bill) => (
          <li key={bill._id}>
            <Link href={orderPath(bill._id)} className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-border px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
              <span className="font-medium">{bill.title}</span>
              <span className="text-right tabular-nums">{formatMoney(bill.due)} <span className="text-xs text-muted-foreground">due · {staffDate(bill.updatedAt)}</span></span>
            </Link>
          </li>
        ))}
      </ul>
      {money.openBillCount > money.openBills.length ? <p className="text-xs text-muted-foreground">Showing the latest {money.openBills.length} of {money.openBillCount}.</p> : null}
      <ButtonLink href={customerCheckoutPath(customerId)} variant="outline" className={TOUCH}>Start a new bill</ButtonLink>
    </div>
  );
}

function MoneyCard({ customerId, onChoose }: { customerId: CustomerId; onChoose: () => void }) {
  const money = useQuery(api.pos.customers.customerMoney, { customerId });
  return (
    <Section title="Money">
      {money === undefined ? <SkeletonRows label="Loading money" rows={1} /> : <MoneyTiles money={money} onChoose={onChoose} />}
    </Section>
  );
}

function MoneyTiles({ money, onChoose }: { money: Money; onChoose: () => void }) {
  const bill = money.openBillCount === 1 ? money.openBills[0] : null;
  return <>
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <MoneyItem label="POS spend" value={formatMoney(money.posSpend)} hint={money.lastPaidAt === null ? "No paid orders" : `${pluralize(money.paidOrders, "paid order")} · last ${staffDate(money.lastPaidAt)}`} />
      <MoneyItem label="Unpaid" value={formatMoney(money.unpaidTotal)} warn={money.unpaidTotal > 0} hint={money.openBillCount ? pluralize(money.openBillCount, "open bill") : "Nothing due"}>
        {bill ? <Link href={orderPath(bill._id)} className={cn(TEXT_LINK, "text-sm font-medium")}>Open bill</Link>
          : money.openBillCount > 1 ? <Button variant="link" className={cn("h-auto justify-self-start p-0", TOUCH)} onClick={onChoose}>Choose open bill</Button> : null}
      </MoneyItem>
      <MoneyItem label="Voucher balance" value={formatMoney(money.voucherBalance)} hint="Usable now" />
    </dl>
    <p className="text-xs text-muted-foreground">
      POS spend is money paid at Checkout, net of refunds. Stay payments and vouchers spent count where they were sold.
      {money.complete ? "" : " Partial: only the latest 100 paid orders and capped refund records are counted."}
    </p>
  </>;
}

function MoneyItem({ label, value, hint, warn = false, children }: { label: string; value: string; hint: string; warn?: boolean; children?: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1 rounded-lg border border-border p-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cn("text-xl font-semibold tabular-nums [overflow-wrap:anywhere] sm:text-2xl", warn && "text-amber-700 dark:text-amber-400")}>{value}</dd>
      <dd className="text-xs text-muted-foreground">{hint}</dd>
      {children ? <dd>{children}</dd> : null}
    </div>
  );
}
