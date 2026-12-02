"use client";

import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { maskContact } from "convex/shared/phone";
import { ChevronLeft, CreditCard, Pencil, RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/components/admin/labels";
import { useStaffAccess } from "@/components/admin/staff-access";
import { CheckoutBackendProvider, useCheckoutBackend, type CustomerDetail, type CustomerId } from "@/components/checkout/backend";
import { customerCheckoutPath, orderPath } from "@/components/checkout/checkout-source";
import { convexCheckoutBackend } from "@/components/checkout/convex-backend";
import { CustomerHistory, EditCustomer, MergeCustomer, MergeProgress, useCustomerWrite } from "@/components/checkout/CustomerDetails";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { MoreMenu } from "@/components/ui/more-menu";
import { Toast, useToast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import Link from "@/platform/link";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { staffDate } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { Failure } from "./customer-parts";
import { CustomerLedger } from "./CustomerLedger";
import { ChaseCard } from "./ChaseCard";
import { ConsentCard } from "./ConsentCard";
import { OccasionsCard } from "./Occasions";
import { MembershipCard } from "./MembershipCard";
import { CustomerChats, CustomerReviews } from "./CustomerLinks";
import { CustomerStays } from "./CustomerStays";
import { CustomerTimeline } from "./CustomerTimeline";
import { chasePath } from "./customer-chase";
import { type Balances, balancesHint, balancesText, billText, type Unpaid, unpaidHeadline, unpaidNotes } from "./customer-history";
import { ValueCard } from "./customer-value";
import { contactLabel, customerPath, directoryPath, initials, readDirectoryState, REVIEW_PATH, TOUCH, viewPath } from "./customer-ui";

type Money = FunctionReturnType<typeof api.pos.customers.customerMoney>;
type Dialogs = "edit" | "notes" | "merge" | "bills" | null;
const DIALOG_COPY = {
  edit: { title: "Edit profile", description: "Issued receipts keep the details they were issued with." },
  notes: { title: "Notes", description: "For staff only. Issued receipts keep the details they were issued with." },
  merge: { title: "Merge into another profile", description: "Use this when the same person was saved twice." },
  bills: { title: "Choose open bill", description: "Open one of this customer's unpaid bills, or start a new one." },
  archivedBills: { title: "Choose open bill", description: "Open one of this customer's unpaid bills." },
} as const;

const CARD = "grid min-w-0 content-start gap-3 rounded-xl border border-border bg-card p-4 sm:p-6";
const TEXT_LINK = cn("inline-flex items-center rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH);
const POS_SPEND_NOTE = "POS spend is what this customer paid at Checkout, minus refunds. Stays (including stays paid at Checkout) and vouchers spent aren't counted here; receipts from before stay payments were itemised may still include stay money.";

/** A customer's page: who they are, their money, orders, notes and change history. */
export function CustomerProfile({ customerId }: { customerId: string }) {
  return (
    <CheckoutBackendProvider backend={convexCheckoutBackend}>
      <div className="mx-auto grid w-full min-w-0 max-w-6xl grid-cols-1 gap-4 px-4 py-4 sm:px-6 sm:pb-6">
        <InlineErrorBoundary
          message="Couldn't load this customer."
          renderFallback={(retry) => <><Breadcrumb /><Failure className={CARD} message="Couldn't load this customer. Check the link, then try again." retry={retry} /></>}
        >
          <ProfileLoader customerId={customerId as CustomerId} />
        </InlineErrorBoundary>
      </div>
    </CheckoutBackendProvider>
  );
}

function ProfileLoader({ customerId }: { customerId: CustomerId }) {
  const profile = useCheckoutBackend().useCustomer(customerId);
  if (profile === undefined) return <><Breadcrumb /><SkeletonRows label="Loading customer" rows={5} /></>;
  if (profile === null) return <><Breadcrumb /><EmptyState action={<BackLink />}>Customer not found. Check the link, or find them in Customers.</EmptyState></>;
  return <Profile profile={profile} />;
}

/** Back to the directory view this person came from in this tab. */
function useBackHref() {
  const owner = useStaffAccess().email ?? "";
  const [href] = useState(() => {
    const state = readDirectoryState(owner);
    if (state?.review) return REVIEW_PATH;
    if (state?.chase) return chasePath(state.chase);
    return state?.archived ? directoryPath(true) : viewPath(state?.view ?? "all", state?.sort);
  });
  return href;
}

function BackLink() {
  return <ButtonLink href={useBackHref()} variant="outline">Back to customers</ButtonLink>;
}

function Breadcrumb({ name }: { name?: string }) {
  const href = useBackHref();
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <li>
          <Link href={href} className={cn("inline-flex items-center gap-1 rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>
            <ChevronLeft aria-hidden className="size-4 sm:hidden" /> Customers
          </Link>
        </li>
        {name ? <><li aria-hidden className="max-sm:hidden">/</li><li aria-current="page" className="min-w-0 truncate text-foreground max-sm:hidden">{name}</li></> : null}
      </ol>
    </nav>
  );
}

function Profile({ profile }: { profile: CustomerDetail }) {
  const actions = useCheckoutBackend().useActions();
  // Below 640px the header's Edit button is hidden, so Edit moves into the menu.
  const phone = useIsMobile(640);
  const contactId = useId();
  const toast = useToast();
  const { pending, error, setError, write } = useCustomerWrite();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [revealed, setRevealed] = useState(false);
  const keptLink = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // A menu item is gone when its dialog closes, so restore focus to the menu trigger.
  const moreButton = useRef<HTMLButtonElement>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const [justMerged, setJustMerged] = useState(false);
  const merged = Boolean(profile.mergedInto);
  const archived = Boolean(profile.archivedAt) && !merged;
  // Adjusting credit is a manager's decision (Customers is company-wide, so owners today).
  const canAdjustCredit = useStaffAccess().capabilities.approve;
  const hasContact = Boolean(profile.phone || profile.email);

  useEffect(() => { if (justMerged && merged) keptLink.current?.focus(); }, [justMerged, merged]);

  /** Runs one write; success closes the dialog and shows a toast, failure stays where it happened. */
  const run = async (task: () => Promise<unknown>, success: string) => {
    const done = await write(task, success);
    if (done) { setDialog(null); toast.show(success); }
    return done;
  };
  const openDialog = (next: Exclude<Dialogs, null>, trigger: HTMLElement | null) => {
    dialogTrigger.current = trigger;
    setError("");
    setDialog(next);
  };
  /** Archive offers Undo in its toast; Restore moves focus to the name, since the Restore button goes away. */
  async function setArchived(value: boolean, revision = profile.revision) {
    const done = await write(() => actions.setCustomerArchived({ customerId: profile._id, expectedRevision: revision, archived: value }), "");
    if (!done) return;
    if (value) toast.show("Customer archived.", { label: "Undo", run: async () => {
      await actions.setCustomerArchived({ customerId: profile._id, expectedRevision: revision + 1, archived: false });
      moreButton.current?.focus();
    } });
    else { toast.show("Customer restored."); heading.current?.focus(); }
  }
  const closeDialog = () => { setError(""); setDialog(null); };
  const copy = dialog ? DIALOG_COPY[dialog === "bills" && archived ? "archivedBills" : dialog] : null;
  const restore = <Button disabled={pending} onClick={() => void setArchived(false)}><RotateCcw aria-hidden className="size-4" /> Restore customer</Button>;
  const chooseBill = (trigger: HTMLButtonElement) => openDialog("bills", trigger);

  return (
    <>
      <Breadcrumb name={profile.name} />
      <header className={cn(CARD, "grid-cols-[auto_minmax(0,1fr)] items-start sm:gap-4 lg:grid-cols-[auto_minmax(0,1fr)_auto]")} aria-busy={pending}>
        <span aria-hidden className="grid size-12 place-items-center rounded-full bg-muted text-lg font-semibold sm:size-20 sm:text-2xl">{initials(profile.name)}</span>
        <div className="grid min-w-0 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 ref={heading} tabIndex={-1} className="text-2xl font-semibold outline-none [overflow-wrap:anywhere]">{profile.name}</h2>
            {merged ? <Badge variant="muted">Merged</Badge> : archived ? <Badge variant="muted">Archived</Badge> : null}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
            <div id={contactId} aria-live="polite" className="flex min-w-0 flex-wrap items-center gap-x-3 [overflow-wrap:anywhere]">
              {revealed ? <>
                {profile.phone ? <a href={`tel:${profile.phone}`} className={cn(TEXT_LINK, "min-w-0 text-foreground")}>{profile.phone}</a> : null}
                {profile.email ? <a href={`mailto:${profile.email}`} className={cn(TEXT_LINK, "min-w-0 text-foreground")}>{profile.email}</a> : null}
              </> : <span>{contactLabel(maskContact(profile.phone, profile.email))}</span>}
            </div>
            {hasContact ? (
              <Button variant="link" className={cn("h-auto w-fit p-0 max-sm:min-h-11", TOUCH)} aria-controls={contactId} aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
                {revealed ? "Hide contact" : "Show contact"}
              </Button>
            ) : null}
          </div>
        </div>
        {merged ? null : (
          <div className="col-span-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:flex sm:flex-wrap lg:col-span-1 lg:justify-end">
            <Button variant="outline" className="max-sm:hidden" disabled={pending} onClick={(event) => openDialog("edit", event.currentTarget)}><Pencil aria-hidden className="size-4" /> Edit profile</Button>
            <div className="min-w-0 max-sm:[&>a]:min-h-11 max-sm:[&>a]:w-full max-sm:[&>button]:min-h-11 max-sm:[&>button]:w-full">
              {archived ? restore : <OpenCheckout customerId={profile._id} onChoose={chooseBill} />}
            </div>
            <MoreMenu
              buttonRef={moreButton}
              label="More customer actions"
              disabled={pending}
              className="max-sm:border-border"
              items={[
                { label: "Edit profile", hidden: !phone, onSelect: () => openDialog("edit", moreButton.current) },
                { label: "Archive customer", hidden: archived, destructive: true, onSelect: () => void setArchived(true) },
                { label: "Merge into another profile…", onSelect: () => openDialog("merge", moreButton.current) },
              ]}
            />
          </div>
        )}
      </header>

      {error && !dialog ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <MergeProgress profile={profile} pending={pending} onResume={() => void run(async () => { const { stopped } = await actions.resumeCustomerMerge({ sourceId: profile._id }); if (stopped) throw new Error(stopped); }, "Merge progress refreshed.")} />
      {profile.mergedInto ? (
        <section className={CARD}>
          <p className="text-sm">This profile was merged into another customer. Its details and history stay here.</p>
          <Link ref={keptLink} href={customerPath(profile.mergedInto)} className={cn(buttonVariants(), "justify-self-start")}>Open kept customer</Link>
        </section>
      ) : (
        <>
          {/* Money and To chase side by side (design §C2), stacked on narrow screens. */}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <InlineErrorBoundary resetKey={profile._id} message="Couldn't load money." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load money for this customer." retry={retry} />}>
              <MoneyCard customerId={profile._id} onChoose={chooseBill} />
            </InlineErrorBoundary>
            <InlineErrorBoundary resetKey={profile._id} message="Couldn't load To chase." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load what to chase for this customer." retry={retry} />}>
              <ChaseCard customerId={profile._id} name={profile.name} canAdd={!archived} className={CARD} onSaved={(message) => toast.show(message)} />
            </InlineErrorBoundary>
          </div>
          <InlineErrorBoundary resetKey={profile._id} message="Couldn't load value." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's value." retry={retry} />}>
            <ValueCard customerId={profile._id} className={CARD} />
          </InlineErrorBoundary>
        </>
      )}

      <InlineErrorBoundary resetKey={profile._id} message="Couldn't load stays." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's stays." retry={retry} />}>
        <CustomerStays customerId={profile._id} canLink={!merged && !archived} readOnly={merged} toast={toast} />
      </InlineErrorBoundary>

      <div className="grid gap-4 lg:grid-cols-3">
        <InlineErrorBoundary resetKey={profile._id} message="Couldn't load history." renderFallback={(retry) => <Failure className={cn(CARD, "lg:col-span-2")} message="Couldn't load this customer's history." retry={retry} />}>
          <CustomerTimeline key={profile._id} customerId={profile._id} className={cn(CARD, "lg:col-span-2")} />
        </InlineErrorBoundary>
        <div className="grid content-start gap-4">
          <Section title="Notes">
            <p className={cn("text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", !profile.notes && "text-muted-foreground")}>{profile.notes || "No notes yet."}</p>
            {merged ? null : <Button variant="link" className={cn("h-auto justify-self-start p-0", TOUCH)} onClick={(event) => openDialog("notes", event.currentTarget)}>{profile.notes ? "Edit notes" : "Add notes"}</Button>}
          </Section>
          {merged ? null : <>
            <InlineErrorBoundary resetKey={profile._id} message="Couldn't load membership." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's membership." retry={retry} />}>
              <MembershipCard customerId={profile._id} className={CARD} />
            </InlineErrorBoundary>
            <InlineErrorBoundary resetKey={profile._id} message="Couldn't load occasions." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's occasions." retry={retry} />}>
              <OccasionsCard customerId={profile._id} canEdit className={CARD} onSaved={(message) => toast.show(message)} />
            </InlineErrorBoundary>
            <InlineErrorBoundary resetKey={profile._id} message="Couldn't load consent." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's marketing consent." retry={retry} />}>
              <ConsentCard customerId={profile._id} canEdit canGrant={!archived} className={CARD} onSaved={(message) => toast.show(message)} />
            </InlineErrorBoundary>
          </>}
        </div>
      </div>

      {merged ? null : (
        <InlineErrorBoundary resetKey={profile._id} message="Couldn't load packages and vouchers." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's packages and vouchers." retry={retry} />}>
          <CustomerLedger customerId={profile._id} className={CARD} canAdjust={!archived && canAdjustCredit} onSaved={(message) => toast.show(message)} />
        </InlineErrorBoundary>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <InlineErrorBoundary resetKey={profile._id} message="Couldn't load chats." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's chats." retry={retry} />}>
          <CustomerChats customerId={profile._id} canLink={!merged && !archived} className={CARD} onSaved={(message) => toast.show(message)} />
        </InlineErrorBoundary>
        <InlineErrorBoundary resetKey={profile._id} message="Couldn't load reviews." renderFallback={(retry) => <Failure className={CARD} message="Couldn't load this customer's reviews." retry={retry} />}>
          <CustomerReviews customerId={profile._id} canLink={!merged && !archived} className={CARD} onSaved={(message) => toast.show(message)} />
        </InlineErrorBoundary>
      </div>

      <Section title="Duplicates & history">
        {merged ? null : <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground max-sm:basis-full">Same person saved twice? Merge archives this profile and moves its orders and stays to the one you keep.</p>
          <Button variant="outline" disabled={pending} onClick={(event) => openDialog("merge", event.currentTarget)}>Merge into another profile…</Button>
        </div>}
        <History customerId={profile._id} />
      </Section>

      <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open && !pending) closeDialog(); }}>
        <DialogContent className="max-sm:px-4" panel={dialog === "merge"} onCloseAutoFocus={(event) => {
          const trigger = dialogTrigger.current;
          dialogTrigger.current = null;
          if (!trigger?.isConnected) return;
          event.preventDefault();
          trigger.focus();
        }}>
          <DialogHeader>
            <DialogTitle>{copy?.title ?? ""}</DialogTitle>
            <DialogDescription>{copy?.description ?? ""}</DialogDescription>
          </DialogHeader>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {dialog === "edit" || dialog === "notes" ? <EditCustomer profile={profile} pending={pending} focus={dialog === "notes" ? "notes" : undefined} onCancel={closeDialog} onSave={async (form, expectedRevision) => { await run(() => actions.updateCustomer({ customerId: profile._id, expectedRevision, ...form }), "Customer saved."); }} /> : null}
          {dialog === "merge" ? <MergeCustomer source={profile} pending={pending} onMerge={async (args) => { if (await run(() => actions.mergeCustomers(args), "Merge started.")) setJustMerged(true); }} /> : null}
          {dialog === "bills" ? (
            <InlineErrorBoundary resetKey={profile._id} message="Couldn't load this customer's open bills." >
              <OpenBills customerId={profile._id} canStart={!archived} />
            </InlineErrorBoundary>
          ) : null}
        </DialogContent>
      </Dialog>
      <Toast {...toast} />
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={CARD}>
      <h3 id={id} className="text-lg font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function History({ customerId }: { customerId: CustomerId }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="outline" className="justify-self-start" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide history" : "Show history"}</Button>
    {open ? (
      <InlineErrorBoundary resetKey={customerId} message="Couldn't load customer history. Try again.">
        <CustomerHistory customerId={customerId} heading="h4" />
      </InlineErrorBoundary>
    ) : null}
  </>;
}

const FIRST_BILL = { numItems: 1, cursor: null };

/**
 * Whether the customer has an open bill (an unpaid order with items): undefined while loading. "No" only when the read
 * is complete; a failed read throws to the nearest boundary, which offers a retry, never a new bill.
 */
function useHasOpenBills(customerId: CustomerId) {
  const bills = useQuery(api.pos.customers.customerOpenBills, { customerId, paginationOpts: FIRST_BILL });
  return bills === undefined ? undefined : bills.page.length > 0 || !bills.isDone;
}

/** Open checkout: no open bill → a new sale with this customer as payer; any → choose a bill or start a new one. */
type ChooseBill = (trigger: HTMLButtonElement) => void;

function OpenCheckout({ customerId, onChoose }: { customerId: CustomerId; onChoose: ChooseBill }) {
  return (
    <InlineErrorBoundary resetKey={customerId} message="Couldn't check this customer's bills." retryLabel="Retry checkout">
      <OpenCheckoutButton customerId={customerId} onChoose={onChoose} />
    </InlineErrorBoundary>
  );
}

function OpenCheckoutButton({ customerId, onChoose }: { customerId: CustomerId; onChoose: ChooseBill }) {
  const hasBills = useHasOpenBills(customerId);
  const icon = <CreditCard aria-hidden className="size-4" />;
  if (hasBills === undefined) return <Button disabled>{icon} Open checkout</Button>;
  if (hasBills) return <Button onClick={(event) => onChoose(event.currentTarget)}>{icon} Open checkout…</Button>;
  return <ButtonLink href={customerCheckoutPath(customerId)}>{icon} Open checkout</ButtonLink>;
}

/** Every open bill with its bill total as Checkout lists it; Start a new bill unless the customer is archived. */
function OpenBills({ customerId, canStart }: { customerId: CustomerId; canStart: boolean }) {
  const { results, status, loadMore } = usePaginatedQuery(api.pos.customers.customerOpenBills, { customerId }, { initialNumItems: 10 });
  if (status === "LoadingFirstPage") return <SkeletonRows label="Loading open bills" rows={2} />;
  return (
    <div className="grid gap-2">
      <ul className="grid gap-1 sm:max-h-80 sm:overflow-y-auto">
        {results.map((bill) => (
          <li key={bill._id}>
            <Link href={orderPath(bill._id)} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-md border border-border px-3 py-2 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{bill.title}</span>
              <span className="min-w-0 tabular-nums [overflow-wrap:anywhere] sm:text-right"><span className="text-xs text-muted-foreground">Bill total </span>{formatMoney(bill.total, bill.currency)} <span className="text-xs text-muted-foreground">· {staffDate(bill.updatedAt)}</span></span>
            </Link>
          </li>
        ))}
      </ul>
      {status === "CanLoadMore" || status === "LoadingMore" ? <Button variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(10)}>Load more bills</Button> : null}
      {canStart ? <ButtonLink href={customerCheckoutPath(customerId)} variant="outline">Start a new bill</ButtonLink> : null}
    </div>
  );
}

function MoneyCard({ customerId, onChoose }: { customerId: CustomerId; onChoose: ChooseBill }) {
  const money = useQuery(api.pos.customers.customerMoney, { customerId });
  const today = useResortBusinessDate();
  const unpaid = useQuery(api.pos.customerHistory.customerUnpaid, { customerId, today });
  const balances = useQuery(api.pos.customerHistory.customerBalances, { customerId, today });
  return (
    <Section title="Money">
      {money === undefined ? <SkeletonRows label="Loading money" rows={1} /> : <MoneyTiles money={money} unpaid={unpaid} balances={balances} onChoose={onChoose} />}
    </Section>
  );
}

/** Why POS spend may be incomplete, in plain words. */
function partialNotes(money: Money) {
  const { partial } = money;
  return [
    partial.merging && "A merge into this profile is still moving orders.",
    // At 100 receipts the cap was reached; below it, a capped read of voids may still hide older receipts.
    partial.olderOrders && (money.receiptsCounted >= 100 ? "POS spend counts only the latest 100 receipts." : "Older receipts may be missing from this total."),
    partial.refundRecords && "Some refunds or stay payments on a receipt aren't counted.",
    partial.otherCurrency && "Orders in other currencies aren't counted.",
  ].filter((note): note is string => Boolean(note));
}

/**
 * POS spend; Unpaid, what open bills still owe as Checkout prices them, each bill linking to it; and
 * Balances, what usable vouchers and packages hold (the ledger below lists them).
 */
function MoneyTiles({ money, unpaid, balances, onChoose }: { money: Money; unpaid: Unpaid | undefined; balances: Balances | undefined; onChoose: ChooseBill }) {
  const notes = [...partialNotes(money), ...(unpaid ? unpaidNotes(unpaid) : [])];
  const balance = balances ? balancesText(balances.summary) : null;
  return <>
    <dl className="grid sm:grid-cols-3 sm:gap-3">
      <MoneyItem label="Unpaid" value={unpaid ? unpaidHeadline(unpaid).value : "…"} hint={unpaid ? unpaidHeadline(unpaid).hint : "Loading open bills"}>
        {unpaid?.bills.length ? <UnpaidBills unpaid={unpaid} onChoose={onChoose} /> : null}
      </MoneyItem>
      <MoneyItem className="sm:order-first" label="POS spend" value={formatMoney(money.posSpend)} hint={money.lastPaidAt === null ? "No paid orders" : `${pluralize(money.paidOrders, "paid order")} · last ${staffDate(money.lastPaidAt)}`}
        info={<InfoTip label="About POS spend" className="sm:hidden">{POS_SPEND_NOTE}</InfoTip>} />
      <MoneyItem label="Balances" value={balances === undefined ? "…" : balance ?? "None"}
        hint={balances === undefined ? "Loading packages and vouchers" : balances.summary.incomplete ? "May be more: not every package or voucher could be read"
          : balances.summary.expiringSoon ? `${pluralize(balances.summary.expiringSoon, "ends", "end")} within 30 days`
          : balancesHint(balances.summary)} />
    </dl>
    <p className="hidden text-xs text-muted-foreground sm:block">{POS_SPEND_NOTE}</p>
    {notes.length ? (
      <ul aria-label="About these totals" className="grid gap-1 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
        {notes.map((note) => <li key={note} className="flex gap-1.5"><TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{note}</li>)}
      </ul>
    ) : null}
  </>;
}

/** Each open bill with what it still owes, linking to it in Checkout. */
function UnpaidBills({ unpaid, onChoose }: { unpaid: Unpaid; onChoose: ChooseBill }) {
  return (
    <div className="grid items-start gap-1 max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:gap-x-3">
      <ul aria-label="Open bills" className="grid max-h-48 gap-1 overflow-y-auto">
        {unpaid.bills.map((bill) => {
          const text = billText(bill);
          return (
            <li key={bill._id}>
              <Link href={orderPath(bill._id)} className={cn("flex items-center justify-between gap-2 rounded-md border border-border px-2 text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring", TOUCH, "min-h-9")}>
                <span className="min-w-0 truncate font-medium">{bill.title}{text.note ? ` · ${text.note}` : ""}</span>
                <span className="tabular-nums">{text.amount}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      <Button variant="link" className={cn("h-auto justify-self-start p-0 text-xs", TOUCH)} onClick={(event) => onChoose(event.currentTarget)}>Choose open bill</Button>
    </div>
  );
}

function MoneyItem({ label, value, hint, children, info, className }: { label: string; value: string; hint: string; children?: ReactNode; info?: ReactNode; className?: string }) {
  return (
    <div className={cn("grid min-w-0 content-start items-baseline gap-x-2 gap-y-1 border-border max-sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] max-sm:border-b max-sm:py-2 max-sm:first:pt-0 max-sm:last:border-b-0 max-sm:last:pb-0 sm:rounded-lg sm:border sm:p-3", className)}>
      <dt className="flex items-center gap-2 text-sm text-muted-foreground">{label}{info}</dt>
      <dd className="min-w-0 text-lg font-semibold tabular-nums [overflow-wrap:anywhere] max-sm:text-right sm:text-2xl">{value}</dd>
      <dd className="text-xs text-muted-foreground max-sm:col-span-2">{hint}</dd>
      {children ? <dd className="min-w-0 max-sm:col-span-2">{children}</dd> : null}
    </div>
  );
}
