import { useQuery, usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { CalendarDays, ChevronRight, Link2, ListOrdered, Plus, Search, UserRound, UserRoundPlus, X } from "lucide-react";
import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState, type FormEvent } from "react";
import { adminTillOnly, worksAtResort } from "@/components/admin/admin-access";
import { CashierAccountMenu } from "@/components/admin/CashierAccountMenu";
import { formatMoney } from "@/shared/format";
import { waitingWords } from "./waiting-words";
import { DAY_MS, resortMidnight, resortTodayIso } from "convex/shared/time";
import { useResortBusinessDate } from "@/shared/format/dates";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Row } from "@/components/ui/layout/row";
import { Label } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useIsMobile } from "@/hooks/use-mobile";
import { CustomerDisplayControl } from "@/components/admin/CustomerDisplayDialog";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { formatReceiptNumber } from "convex/shared/orderMath";
import type { Attachable, CustomerId, NewCustomer, OrderFilter, OrderId, OrderView, PayerPreview } from "./types";
import { useCustomerPage } from "./customer-page";
import { useCheckoutActions } from "./checkout-actions";
import { billWords, orderTime } from "./checkout-ui";
import { CheckoutDialogContent } from "./CheckoutLayers";
import { InlineErrorBoundary } from "./ErrorBoundary";
import type { Run } from "./useOrderWrites";
import { OrderLifecycle } from "./OrderLifecycle";
import LoadFailed, { lazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { useCustomerLens } from "@/components/admin/customers/use-customer-lens";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { ArchivedMatches, CustomerLabel, customerFromQuery } from "./customer-label";
import type { CreateFn, CreateOutcome, PickFn, SavedCustomer } from "./CustomerForm";
import { opensInPlace } from "@/platform/href";
import { useRouter } from "@/platform/navigation";
import { orderPath } from "./checkout-source";

const NotKeptBills = lazy(() => import("./NotKeptBills"));

type Panel = "customer" | "booking" | "orders" | "display" | null;

/** The customer quick view (Customers redesign PR 6), loaded when first opened so Checkout's bundle doesn't carry the profile. */
const CustomerQuickView = lazy(() => import("@/components/admin/customers/CustomerQuickView").then((module) => ({ default: module.CustomerQuickView })));

/** "View / edit", so Checkout's bundle doesn't carry it. Fetched when the customer window opens, so a tap doesn't wait. */
const CustomerDetails = lazyPart(() => import("./CustomerDetails"), "CustomerDetails", {
  waiting: ({ onBack }) => <><DetailsHeader /><Spinner label="Loading customer" /><Button variant="outline" onClick={onBack}>Back to customers</Button></>,
  failed: ({ onBack }, failure) => <><DetailsHeader /><LoadFailed {...failure} close={onBack} /></>,
});
/** Checks a phone with every country's rules, which weigh more than the rest of this strip. Fetched like the details. */
const CustomerForm = lazyPart(() => import("./CustomerForm"), "CustomerForm", {
  waiting: ({ onCancel }) => <><NewHeader /><Spinner label="Loading the form" /><Button variant="outline" onClick={onCancel}>Back</Button></>,
  failed: ({ onCancel }, failure) => <><NewHeader /><LoadFailed {...failure} close={onCancel} /></>,
});
const NewHeader = () => <DialogHeader><DialogTitle>New customer</DialogTitle><DialogDescription>Saved as a reusable profile and linked to this order.</DialogDescription></DialogHeader>;
const DetailsHeader = () => <DialogHeader><DialogTitle>Customer details</DialogTitle><DialogDescription>Correct this profile without creating a duplicate.</DialogDescription></DialogHeader>;

/**
 * The order on screen: its number (or "New order", on narrow screens only; wide ones show it in
 * the order panel), the booking it belongs to and, separately, the customer who pays, plus Orders
 * (unpaid, paid, voided) and New order. The booking's guest and the customer can be different
 * people; linking a customer never changes the booking.
 */
export function OrderStrip({
  view,
  title,
  run,
  onOrderChange,
  canStartNew = false,
  customerDisplay,
  ordersFilterScope,
  payer,
  saleId = 0,
  findReceipt = false,
  onFindStarted,
  onFindClosed,
}: {
  view: OrderView | null | undefined;
  title: string;
  run: Run;
  onOrderChange: (orderId: OrderId | null) => void;
  /** Invalid/missing source links can be cleared even when there is no loaded order. */
  canStartNew?: boolean;
  /** Display pairing opens from More on phones and from its own button on wider screens. */
  customerDisplay?: { orderId: string | null | undefined };
  ordersFilterScope?: string;
  /** The new sale's ?customer= payer (CheckoutView): shown in place of Customer until the first item links them. */
  payer?: { preview: PayerPreview | undefined; loading: boolean; onClear: () => void };
  /** The sale on screen (useOrderWrites): changes only when a new sale starts. */
  saleId?: number;
  /** Open Orders at the number field (admin search's "Find receipt"). */
  findReceipt?: boolean;
  onFindStarted?: () => void;
  onFindClosed?: () => void;
}) {
  const actions = useCheckoutActions();
  // Cashiers get the open orders and today's receipts by number, not the full order lists (an operations area).
  const access = useStaffAccess();
  const cashier = access.role === "cashier";
  // A cashier with only the till: their account sits at the end of this bar.
  const tillOnly = adminTillOnly(access);
  const router = useRouter();
  const dayCount = { label: "End-of-day count", hidden: !worksAtResort(access), onSelect: () => router.push("/admin/cash-count") };
  const [panel, setPanel] = useState<Panel>(null);
  const [ordersFilter, setOrdersFilter] = useState<OrderFilter>("unpaid");
  const filterKey = ordersFilterScope ? `checkout:orders-filter:${ordersFilterScope}` : null;
  function changeOrdersFilter(filter: OrderFilter) {
    setOrdersFilter(filter);
    if (!filterKey) return;
    try { sessionStorage.setItem(filterKey, filter); } catch { /* Browser storage can be disabled. */ }
  }
  const [ordersPending, setOrdersPending] = useState(false);
  const [customerPending, setCustomerPending] = useState(false);
  const order = view?.order;
  // The order's own booking, else the first it charges; `more` counts the other bookings it charges.
  const source = view?.source ?? null;
  const more = Math.max((view?.sources.length ?? 0) - 1, 0);
  const customer = view?.customer ?? null;
  // Adding a booking would start the order, so it waits until the ?customer= payer is checked.
  const payerLoading = Boolean(payer?.loading);
  const dialogSession = useRef(0);
  const changePanel = (next: Panel) => {
    if (next === "orders" && !cashier && filterKey) {
      try {
        const stored = sessionStorage.getItem(filterKey);
        setOrdersFilter(FILTERS.find(filter => filter.value === stored)?.value ?? "unpaid");
      } catch { /* The in-memory filter still works. */ }
    }
    dialogSession.current += 1;
    setPanel(next);
  };
  const close = () => changePanel(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [asked, setAsked] = useState(false);
  if (findReceipt !== asked) {
    setAsked(findReceipt);
    if (findReceipt) {
      setPanel("orders");
      setLookingUp(true);
    }
  }
  if (lookingUp && panel !== "orders") setLookingUp(false);
  useEffect(() => {
    if (asked) onFindStarted?.();
  }, [asked, onFindStarted]);
  // A booking dialog belongs to its sale: it closes when a new sale starts (another payer, another
  // order from history or a link), and stays open when its own first attach creates the order.
  const [panelSale, setPanelSale] = useState(saleId);
  if (panelSale !== saleId) {
    setPanelSale(saleId);
    if (panel === "booking") setPanel(null);
  }
  // Phones keep Orders beside the customer and place occasional actions in More.
  const phone = useIsMobile(640) === true;
  const strip = useRef<HTMLDivElement>(null);
  const focusMore = (event: Event) => {
    const more = strip.current?.querySelector<HTMLElement>(`[aria-label="${MORE_LABEL}"]`);
    if (!more) return;
    event.preventDefault();
    more.focus();
  };

  // Customer writes go through the order's write queue like every other change. The dialog stays
  // open until they succeed, and a failure is shown in the dialog with what was typed kept.
  async function link(customerId: CustomerId): Promise<string | null> {
    const session = dialogSession.current;
    const outcome: { error: string | null } = { error: null };
    await run(async (orderId) => {
      try {
        return await actions.linkCustomer({ orderId, customerId });
      } catch (err) {
        outcome.error = errorText(err, "Couldn't link the customer. Try again.");
        return null;
      }
    }, () => {
      // The queue guards the original order; this token also guards a reopened dialog.
      if (outcome.error === null && dialogSession.current === session) close();
    });
    return outcome.error;
  }
  /**
   * Creates the profile, then links it. When the profile was saved but linking failed, its id is
   * returned so a retry only links it and never saves the same person twice.
   */
  async function create(details: NewCustomer, saved?: CustomerId): Promise<CreateOutcome> {
    const session = dialogSession.current;
    const outcome: CreateOutcome = { customerId: saved, error: null };
    await run(async (orderId) => {
      let customerId = saved;
      try {
        customerId ??= await actions.createCustomer(details);
      } catch (err) {
        outcome.error = errorText(err, "Couldn't save the customer. Try again.");
        return null;
      }
      outcome.customerId = customerId;
      try {
        return await actions.linkCustomer({ orderId, customerId });
      } catch (err) {
        outcome.error = `${details.name.trim()} is saved as a customer but isn't linked to this order yet: ${errorText(err, "the link didn't save.")} Try again to link them.`;
        return null;
      }
    }, () => {
      // The queue guards the original order; this token also guards a reopened dialog.
      if (outcome.error === null && dialogSession.current === session) close();
    });
    return outcome;
  }
  function unlink() {
    close();
    void run(async (orderId) => (orderId ? actions.unlinkCustomer({ orderId }) : null));
  }

  return (
    <div ref={strip} className={cn("flex items-center px-4 pt-3 pb-2 sm:px-6", "flex-wrap", phone ? "gap-2" : "gap-x-3 gap-y-2")}>
      <div className={cn(phone ? "min-w-20 flex-1" : "min-w-0 max-w-full", !source && !view?.parentOrder && "lg:hidden")}>
        {/* Wide screens name the order once, in the order panel beside the catalog (shown from lg). */}
        <p className="truncate text-sm font-semibold lg:hidden" data-testid="order-title">{title}</p>
        {source || view?.parentOrder ? <p className="truncate text-xs text-muted-foreground">
          {source ? (
            <>
              <CalendarDays aria-hidden className="mr-1 inline size-3.5 align-[-2px]" />
              {source.name} · {source.reference}
              {source.guestName ? ` · Guest: ${source.guestName}` : ""}
              {more ? ` · +${more} more ${more === 1 ? "booking" : "bookings"}` : ""}
            </>
          ) : null}
          {view?.parentOrder ? ` · Follows ${view.parentOrder.title}` : ""}
        </p> : null}
      </div>

      {/* Each button is its dialog's trigger, so closing the dialog puts focus back on it. On a
          phone, Add booking and New order sit in ⋯, and focus goes back to ⋯. */}
      {payer && !order ? <PendingPayer payer={payer} phone={phone} /> : <Dialog open={panel === "customer"} onOpenChange={(open) => { if (!customerPending) changePanel(open ? "customer" : null); }}>
        <DialogTrigger asChild>
          <Button variant="outline" className={cn(// On a phone the row wraps only for large text: a long name is cut to the room the title and the buttons leave.
            phone ? "max-w-[min(40vw,calc(100vw-14rem))] min-w-11 shrink px-3" : "max-w-[60vw]")} disabled={order?.state === "discarded"} aria-label={customer ? `Customer: ${customer.name}. Change customer` : "Customer"}>
            {customer ? <UserRound aria-hidden className="size-4" /> : <UserRoundPlus aria-hidden className="size-4" />}
            <span className="truncate">{customer ? customer.name : "Customer"}</span>
          </Button>
        </DialogTrigger>
        <CheckoutDialogContent className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto">
          {panel === "customer" ? <CustomerPicker onOpenOrder={(id) => { close(); onOrderChange(id); }} view={view ?? null} onLink={link} onCreate={create} onUnlink={unlink} onPending={setCustomerPending} /> : null}
        </CheckoutDialogContent>
      </Dialog>}

      <Dialog open={panel === "booking"} onOpenChange={(open) => changePanel(open ? "booking" : null)}>
        {phone ? null : (
          <DialogTrigger asChild>
            <Button variant="outline" disabled={order?.state === "discarded" || payerLoading}>
              <Link2 aria-hidden className="size-4" /> Add booking
            </Button>
          </DialogTrigger>
        )}
        <CheckoutDialogContent onCloseAutoFocus={phone ? focusMore : undefined} className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
          {panel === "booking" ? <AttachList orderId={order?._id ?? null} run={run} onDone={close} /> : null}
        </CheckoutDialogContent>
      </Dialog>

      <div className={cn("flex justify-end gap-2", phone ? "ml-auto shrink-0" : "ml-auto max-w-full flex-wrap")}>
        {customerDisplay ? <CustomerDisplayControl orderId={customerDisplay.orderId} controls={{
          open: panel === "display",
          onOpenChange: (open) => changePanel(open ? "display" : null),
          showTrigger: !phone,
          onCloseAutoFocus: phone ? focusMore : undefined,
        }} /> : null}
        <Dialog open={panel === "orders"} onOpenChange={(open) => { if (ordersPending) return; changePanel(open ? "orders" : null); if (!open && lookingUp) onFindClosed?.(); }}>
          <DialogTrigger asChild>
            {phone ? (
              <Button variant="outline" size="icon" className="size-11" aria-label="Orders">
                <ListOrdered aria-hidden className="size-5" />
              </Button>
            ) : (
              <Button variant="outline">
                <ListOrdered aria-hidden className="size-4" />
                <span>Orders</span>
              </Button>
            )}
          </DialogTrigger>
          <CheckoutDialogContent onOpenAutoFocus={(event) => {
            const field = lookingUp ? document.getElementById("order-lookup") : null;
            if (!field) return;
            event.preventDefault();
            field.focus();
          }} onEscapeKeyDown={(e) => { if (ordersPending) e.preventDefault(); }} onPointerDownOutside={(e) => { if (ordersPending) e.preventDefault(); }} panel className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Orders</DialogTitle>
              <DialogDescription className="text-pretty">{cashier ? "Open orders on every till. Look up today's receipts by order or receipt number." : "Find an order by order or receipt number, or browse by status."}</DialogDescription>
            </DialogHeader>
            {panel === "orders" ? (cashier ? <OpenOrders currentId={order?._id} onOpen={(id) => { close(); onOrderChange(id); }} /> : <OrdersBrowser filter={ordersFilter} onFilterChange={changeOrdersFilter} onPending={setOrdersPending} currentId={order?._id} onOpen={(id) => { close(); onOrderChange(id); }} />) : null}
          </CheckoutDialogContent>
        </Dialog>
        {phone ? (
          <MoreMenu
            label={MORE_LABEL}
            items={[
              { label: "Add booking", disabled: order?.state === "discarded" || payerLoading, onSelect: () => changePanel("booking") },
              { label: "New order", hidden: !order && !canStartNew, onSelect: () => onOrderChange(null) },
              { label: "Customer display", hidden: !customerDisplay, onSelect: () => changePanel("display") },
              dayCount,
            ]}
          />
        ) : (
          <>
            {order || canStartNew ? (
              <Button variant="outline" onClick={() => onOrderChange(null)} aria-label="New order">
                <Plus aria-hidden className="size-4" />
                <span>New order</span>
              </Button>
            ) : null}
            <MoreMenu label={MORE_LABEL} items={[dayCount]} />
          </>
        )}
        {/* Marked, so the admin frame's own copy (for pages without this bar) stays hidden. */}
        {tillOnly ? <span data-till-account="" className="contents"><CashierAccountMenu /></span> : null}
      </div>
    </div>
  );
}

const MORE_LABEL = "More checkout actions";

/**
 * A ?customer= payer before the first item: their name and when they'll be linked, or why they can't
 * be. On phones it takes its own row under the title and actions.
 */
function PendingPayer({ payer, phone }: { payer: NonNullable<Parameters<typeof OrderStrip>[0]["payer"]>; phone: boolean }) {
  const { preview } = payer;
  return (
    <div role="group" aria-label="Customer for this sale" className={cn("flex min-w-0 items-center gap-2 rounded-lg border border-border py-1 pr-1 pl-3 text-sm", phone ? "order-last basis-full" : "max-w-[60vw]")}>
      <UserRound aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0" aria-live="polite">
        {preview === undefined ? <span className="block text-muted-foreground">Loading customer…</span>
          : preview.problem ? <span className="block text-destructive">{preview.problem}</span>
          : <><span className="block truncate font-medium">{preview.name}</span><span className="block truncate text-xs text-muted-foreground">Linked when you add the first item</span></>}
      </span>
      <Button variant="ghost" size="icon" className="size-9 shrink-0" aria-label="Remove customer from this sale" onClick={payer.onClear}>
        <X aria-hidden className="size-4" />
      </Button>
    </div>
  );
}


const SEARCH_FAILED = "Couldn't search customers. Check your connection and try again.";

function CustomerPicker({
  view,
  onLink,
  onCreate,
  onUnlink,
  onOpenOrder,
  onPending,
}: {
  view: OrderView | null;
  onLink: PickFn;
  onCreate: CreateFn;
  onUnlink: () => void;
  onOpenOrder: (id: OrderId) => void;
  onPending: (pending: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<NewCustomer | null>(null);
  // A profile Add and link saved but couldn't link; offered here so it isn't saved again.
  const [saved, setSaved] = useState<SavedCustomer | null>(null);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState("");
  const [profileId, setProfileId] = useState<CustomerId | null>(null);
  // Checkout's front-desk quick view of the linked customer (Customers redesign PR 6).
  const [quickId, setQuickId] = useState<CustomerId | null>(null);
  const quickButton = useRef<HTMLButtonElement>(null);
  const { lens } = useCustomerLens();
  const deferred = useDeferredValue(query);
  const typed = query.trim();
  const current = view?.customer ?? null;
  const source = view?.source ?? null;
  // The order view gives cashiers contact cards only: no profiles, history or archive.
  const cashier = useStaffAccess().role === "cashier";
  useEffect(() => { CustomerForm.preload(); if (!cashier) CustomerDetails.preload(); }, [cashier]);

  async function pick(customerId: CustomerId) {
    if (linking) return;
    setLinking(true);
    setError("");
    const failed = await onLink(customerId);
    if (failed) {
      setError(failed);
      setLinking(false);
    }
  }

  if (form) return <CustomerForm initial={form} onCancel={() => setForm(null)} onPick={onLink} onCreate={onCreate} onSaved={setSaved} />;
  if (profileId) return <InlineErrorBoundary resetKey={profileId} message="Couldn't load this customer. Check your connection and retry."><CustomerDetails key={profileId} customerId={profileId} onBack={() => setProfileId(null)} onOpen={setProfileId} onOpenOrder={onOpenOrder} onPending={onPending} /></InlineErrorBoundary>;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Customer</DialogTitle>
        <DialogDescription>Who pays for this order, separate from the booking&apos;s guest.</DialogDescription>
      </DialogHeader>
      {current ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
          <CustomerLabel customer={current} />
          <div className="flex flex-wrap items-center gap-2">
            {lens?.quickView ? <Button ref={quickButton} variant="outline" size="sm" onClick={() => setQuickId(current._id)}>Quick view</Button> : null}
            {cashier ? null : <Button variant="outline" size="sm" onPointerEnter={CustomerDetails.preload} onFocus={CustomerDetails.preload} onClick={() => setProfileId(current._id)}>View / edit</Button>}
            <Button variant="outline" size="sm" onClick={onUnlink}>
              <X aria-hidden className="size-3.5" /> Remove
            </Button>
          </div>
        </div>
      ) : null}
      {quickId ? (
        // A failed read (or the chunk) stays here with a retry; the sale on screen is untouched.
        <InlineErrorBoundary resetKey={quickId} message="Couldn't open this customer's quick view. Try again.">
          <Suspense fallback={<Spinner label="Loading customer" />}>
            <CustomerQuickView key={quickId} customerId={quickId} mode="desk" onClose={() => setQuickId(null)} returnFocus={() => quickButton.current}
              onOpenBill={(orderId) => { setQuickId(null); onOpenOrder(orderId); }} />
          </Suspense>
        </InlineErrorBoundary>
      ) : null}
      {saved && saved.customerId !== current?._id ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-400/40 dark:bg-amber-400/10">
          <span>{saved.name} is saved as a customer but isn&apos;t linked to this order yet.</span>
          <Button size="sm" disabled={linking} onClick={() => pick(saved.customerId)}>Link</Button>
        </div>
      ) : null}

      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, phone or email" aria-label="Search customers" className="pl-9" autoFocus />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {/* A failed search stays in this dialog with a retry; the order on screen is untouched. */}
      <InlineErrorBoundary resetKey={deferred.trim()} message={SEARCH_FAILED}>
        <CustomerResults query={deferred} currentId={current?._id} disabled={linking} onPick={pick} onOpenArchived={cashier ? undefined : setProfileId} />
      </InlineErrorBoundary>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setForm(customerFromQuery(typed))}>
          <UserRoundPlus aria-hidden className="size-4" /> New customer
        </Button>
        {source?.guestName ? (
          <Button variant="ghost" onClick={() => setForm({ name: source.guestName ?? "", phone: source.guestPhone ?? "", email: source.guestEmail ?? "" })}>
            Use booking guest&apos;s details
          </Button>
        ) : null}
      </div>
    </>
  );
}

/**
 * Active customers link to the sale. Managers can search archived customers
 * matches on request, which open the profile to restore.
 */
function CustomerResults({ query, currentId, disabled, onPick, onOpenArchived }: { query: string; currentId: CustomerId | undefined; disabled: boolean; onPick: (id: CustomerId) => void; onOpenArchived?: (id: CustomerId) => void }) {
  const { results, status, loadMore } = useCustomerPage(query, false);
  const typed = query.trim();
  const [showArchived, setShowArchived] = useState(false);
  return (
    <><ul className="grid max-h-72 gap-1 overflow-y-auto" aria-label="Customers">
      {status === "LoadingFirstPage" ? <li className="px-3 py-2"><Spinner label="Searching" /></li> : null}
      {results.map((customer) => (
        <li key={customer._id}>
          <button
            type="button"
            disabled={disabled || Boolean(customer.mergedInto) || customer._id === currentId}
            onClick={() => onPick(customer._id)}
            className="w-full rounded-lg px-3 py-2 text-left hover:bg-muted disabled:opacity-60"
          >
            <CustomerLabel customer={customer} />
          </button>
        </li>
      ))}
      {status === "Exhausted" && results.length === 0 ? <li className="px-3 py-2 text-sm text-muted-foreground">{typed.length >= 2 ? `No customer matches “${typed}”.` : "Type a name, phone or email."}</li> : null}
    </ul>
    {status === "CanLoadMore" || status === "LoadingMore" ? <Button variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(20)}>Load more customers</Button> : null}
    {onOpenArchived && typed.length >= 2 ? <>
      <Button variant="outline" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>Search archived</Button>
      {showArchived ? <ArchivedMatches query={query} disabled={disabled} onOpen={onOpenArchived} /> : null}
    </> : null}</>
  );
}

function AttachList({ orderId, run, onDone }: { orderId: OrderId | null; run: Run; onDone: () => void }) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a booking</DialogTitle>
        <DialogDescription>
          Unpaid stays and appointments: this order&apos;s booking, the customer&apos;s bookings, or search by reference, phone, email or guest name. Only what you add is charged.
        </DialogDescription>
      </DialogHeader>
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Reference, phone, email or name" aria-label="Search bookings" className="pl-9" autoFocus />
      </div>
      {/* A failed lookup (suggestions or search) stays in this dialog with a retry; the order on screen is untouched. */}
      <InlineErrorBoundary resetKey={deferred.trim()} message="Couldn't load bookings. Check your connection and try again.">
        <AttachResults orderId={orderId} query={deferred} run={run} onDone={onDone} />
      </InlineErrorBoundary>
      <Button variant="outline" onClick={onDone}>Done</Button>
    </>
  );
}

function AttachResults({ orderId, query, run, onDone }: { orderId: OrderId | null; query: string; run: Run; onDone: () => void }) {
  // A late attach closes only the picker it was made from, never one reopened afterwards.
  const live = useRef(true);
  // Set on mount too: StrictMode's rehearsal unmount would otherwise leave it false.
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const actions = useCheckoutActions();
  const text = query.trim();
  const rows = useQuery(api.pos.sourceReads.listAttachable, useForToday(orderId || text.length >= 2 ? { orderId: orderId ?? undefined, query: text || undefined } : "skip"));
  const lookup = useQuery(api.pos.sourceReads.attachLookupStatus, { orderId: orderId ?? undefined, query: text || undefined });
  const searching = query.trim().length >= 2;

  // Stays open while there is more to add, so a stay and its appointment take one visit.
  const [attachError, setAttachError] = useState("");
  async function attach(row: Attachable) {
    const target = row.kind === "booking" ? { bookingId: row.id as Id<"bookings"> } : { appointmentId: row.id as Id<"appointments"> };
    const more = rows?.some((other) => other.id !== row.id && other.onOrder === null && !other.unavailableReason);
    setAttachError("");
    let reason = "Couldn’t attach this booking or appointment. Try again or choose another result.";
    const ok = await run(async (current, payerArgs) => {
      try {
        return await actions.attach({ orderId: current, ...payerArgs, ...target });
      } catch (err) {
        reason = errorText(err, reason);
        throw err;
      }
    // Closes only while its sale is on screen (run's check) and this picker is still the one open.
    }, () => { if (!more && live.current) onDone(); }, (message) => { reason = message; });
    // Refused before it ran (the payer is still loading): said in this dialog only.
    if (!ok && live.current) setAttachError(reason);
  }

  return (
    <>
      {attachError ? <p role="alert" className="text-sm text-destructive">{attachError}</p> : null}
      {lookup?.complete === false ? (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs dark:border-amber-400/40 dark:bg-amber-400/10">
          {lookup.bookingsIncomplete
            ? "This contact has a long booking history, so the search is incomplete. Search the stay by its reference, or open checkout from its booking."
            : "Some older appointments can't be found by phone or email yet. Search them by reference or guest name, or ask an admin to finish the appointment lookup migration."}
        </p>
      ) : null}
      {(rows === undefined || (rows.length === 0 && lookup === undefined)) && (orderId || searching) ? (
        <Spinner label="Loading bookings" />
      ) : rows?.length ? (
        <ul className="grid max-h-[50dvh] gap-2 overflow-y-auto">
          {rows.map((row) => {
            const here = row.onOrder !== null && row.onOrder._id === orderId;
            const elsewhere = row.onOrder !== null && !here;
            return (
              <li key={row.id} className="flex items-center justify-between gap-3 rounded-xl border border-border p-3">
                <span className="min-w-0">
                  <span className="block text-sm font-semibold [overflow-wrap:anywhere]">{row.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{row.detail}</span>
                  <span className="block truncate text-xs text-muted-foreground">Guest: {row.guestName || "Unnamed"}</span>
                  <span className="block text-xs text-muted-foreground">
                    {formatMoney(row.price, row.currency)}
                    {row.deposit ? ` · ${formatMoney(row.deposit, row.currency)} paid in advance` : ""}
                  </span>
                  {row.unavailableReason ? <span className="mt-1 block text-xs text-destructive">{row.unavailableReason}</span> : null}
                </span>
                <Button size="sm" variant={here || elsewhere ? "ghost" : "default"} disabled={here || elsewhere || Boolean(row.unavailableReason)} onClick={() => attach(row)}>
                  {here ? "On this order" : elsewhere ? `On ${row.onOrder?.title}` : "Add"}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          {searching || orderId ? (lookup?.complete === false ? "No matches in the records searched." : "No unpaid bookings or appointments found.") : "Search for a booking by its reference, the guest's phone, email or name."}
        </p>
      )}
    </>
  );
}

/**
 * A cashier's way back to an order: the unpaid ones, as pos.listOpenOrders returns them (latest
 * change first), one tap each. Today's paid receipts aren't listed, so they open by number below.
 */
export function OpenOrders({ currentId, onOpen }: { currentId: OrderId | undefined; onOpen: (orderId: OrderId) => void }) {
  return (
    <div className="grid gap-4">
      <p className="text-xs text-muted-foreground">Open</p>
      <InlineErrorBoundary message="Couldn't load orders. Check your connection and try again.">
        <OpenOrdersList currentId={currentId} onOpen={onOpen} />
      </InlineErrorBoundary>
      <InlineErrorBoundary message="" renderFallback={() => null}>
        <Suspense fallback={null}><NotKeptBills onOpen={onOpen} /></Suspense>
      </InlineErrorBoundary>
      <p className="text-xs text-muted-foreground">Paid today</p>
      <InlineErrorBoundary message="Couldn't load today’s paid bills. Check your connection and try again.">
        <PaidOrders cashier currentId={currentId} onOpen={onOpen} />
      </InlineErrorBoundary>
      <OrderNumberLookup cashier onOpen={onOpen} />
    </div>
  );
}

/** Bills with money pending, above the rest and the oldest first; `ids` keeps them out of the list below. */
function useWaitingBills(currentId: OrderId | undefined, onOpen: (orderId: OrderId) => void, shown = true) {
  const bills = useQuery(api.pos.payDesk.waitingBills, shown ? {} : "skip") ?? [];
  return {
    ids: new Set<OrderId>(bills.map((bill) => bill.orderId)),
    list: bills.length ? (
      <div className="grid gap-1">
        <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Waiting for money · {bills.length}</p>
        <ul className="divide-y divide-border" aria-label="Waiting for money">
          {bills.map((bill) => (
            <li key={bill.orderId}>
              <button type="button" onClick={() => onOpen(bill.orderId)} aria-current={bill.orderId === currentId ? "true" : undefined}
                className="flex min-h-14 w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{bill.title}</span>
                  <span className="block text-sm font-medium tabular-nums">{waitingWords(bill)}</span>
                  <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{[bill.tillLabel, bill.who].filter(Boolean).join(" · ")}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    ) : null,
  };
}

function OpenOrdersList({ currentId, onOpen }: { currentId: OrderId | undefined; onOpen: (orderId: OrderId) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(api.pos.orders.listOpenOrders, {}, { initialNumItems: 20 });
  const waiting = useWaitingBills(currentId, onOpen);
  const rest = results.filter((row) => !waiting.ids.has(row._id));
  const currentRow = useCurrentRowInView(results.some(row => row._id === currentId));
  if (status === "LoadingFirstPage") return <Spinner label="Loading orders" />;
  if (!results.length && !waiting.list && status === "Exhausted") return <p className="text-sm text-muted-foreground">No open orders. Close this and tap an item to start one, or find today’s receipt by its number below.</p>;
  return (
    <div className="grid gap-2">
      {waiting.list}
      <ul ref={currentRow} className="max-h-[50dvh] divide-y divide-border overflow-y-auto" aria-label="Open orders">
        {rest.map((row) => (
          <li key={row._id}>
            <button
              type="button"
              onClick={() => onOpen(row._id)}
              aria-current={row._id === currentId ? "true" : undefined}
              aria-label={`${row.title}${billWords(row) ? `, ${billWords(row)}` : ""}, ${row.customerName ?? "No customer"}${row.bookingReference ? `, ${row.bookingReference}` : ""}, updated ${orderTime(row.updatedAt)}, ${row.itemCount} ${row.itemCount === 1 ? "item" : "items"}, ${formatMoney(row.due, row.currency)} due${row._id === currentId ? ", current order" : ""}`}
              className="flex min-h-14 w-full items-center justify-between gap-3 px-1 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">
                  {row.title}
                  {row._id === currentId ? <Badge variant="secondary" className="ml-2 font-medium">Current</Badge> : null}
                </span>
                <span className="flex min-w-0 flex-wrap gap-x-1 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate">{row.customerName ?? "No customer"}</span>
                  {row.bookingReference && <span className="break-all">{row.bookingReference}{row.otherBookings ? ` +${row.otherBookings}` : ""}</span>}
                  <span>{row.itemCount} {row.itemCount === 1 ? "item" : "items"}</span>
                </span>
                {billWords(row) ? <span className="block truncate text-xs">{billWords(row)}</span> : null}
                <span className="block text-xs text-muted-foreground">Updated {orderTime(row.updatedAt)}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-right">
                  <span className="block text-[15px] font-semibold font-sans tabular-nums">{formatMoney(row.due, row.currency)}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE)}>
          {status === "LoadingMore" ? <Spinner label="Loading more orders" className="text-current" /> : null}
          Load more
        </Button>
      ) : null}
    </div>
  );
}

function OrderNumberLookup({ cashier = false, onOpen }: { cashier?: boolean; onOpen: (orderId: OrderId) => void }) {
  const [text, setText] = useState("");
  const [number, setNumber] = useState<number | null>(null);
  const [error, setError] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    const raw = text.trim();
    const digits = raw.replace(/^r\s*-?\s*/i, "").replace(/^(order\s*)?#?\s*/i, "");
    const value = Number(digits);
    if (!/^\d+$/.test(digits) || !Number.isSafeInteger(value) || value <= 0) {
      setError("Enter a positive whole order number.");
      setNumber(null);
      return;
    }
    setError("");
    setNumber(Number.isSafeInteger(value) && value > 0 ? value : null);
  }
  return (
    <form onSubmit={submit} className={cn("grid gap-2", cashier && "border-t border-border pt-3")}>
      <Label htmlFor="order-lookup" className="text-xs text-muted-foreground">Order or receipt number</Label>
      <div className="flex gap-2">
        <Input id="order-lookup" value={text} aria-invalid={Boolean(error)} aria-describedby={error ? "order-lookup-error" : undefined} onChange={(e) => { setText(e.target.value); setError(""); setNumber(null); }} placeholder="e.g. 1043 or R-000042" />
        <Button type="submit" className="disabled:opacity-100 disabled:bg-muted disabled:text-muted-foreground" disabled={!text.trim()}>Go</Button>
      </div>
      {error ? <p id="order-lookup-error" role="alert" className="text-sm text-destructive">{error}</p> : null}
      {number !== null ? <InlineErrorBoundary resetKey={String(number)} retryLabel="Retry" message="Couldn’t find this order. Try again."><OrderLookupResult number={number} receipt={/^r/i.test(text.trim())} cashier={cashier} onOpen={onOpen} /></InlineErrorBoundary> : null}
    </form>
  );
}

/** Query failures stay inside the result, preserving the number typed in the form. */
function OrderLookupResult({ number, receipt, cashier, onOpen }: { number: number; receipt: boolean; cashier: boolean; onOpen: (id: OrderId) => void }) {
  const found = useQuery(api.pos.orders.findOrderByNumber, { orderNumber: number, receipt });
  const opened = useRef<number | null>(null);
  useEffect(() => {
    if (!found || opened.current === number) return;
    opened.current = number;
    onOpen(found);
  }, [number, found, onOpen]);
  if (found === undefined) return <Spinner label="Finding order" />;
  if (found === null) return <p role="status" className="text-sm text-pretty text-muted-foreground">{cashier ? "No open order or receipt from today has this number. Check it, or ask a manager for an older receipt." : "No order found. Check the number or browse by status."}</p>;
  return null;
}

/**
 * Brings the current order into view when its page arrives. Later updates never move the list.
 */
function useCurrentRowInView(currentRowLoaded: boolean) {
  const list = useRef<HTMLUListElement>(null);
  const done = useRef(false);
  useEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!currentRowLoaded || done.current || !list.current) return;
    done.current = true;
    if (!row) return;
    const box = list.current.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.top < box.top || at.bottom > box.bottom) list.current.scrollTop += at.top - box.top - (box.height - at.height) / 2;
  }, [currentRowLoaded]);
  return list;
}

const FILTERS: Array<{ value: OrderFilter; label: string; empty: string }> = [
  { value: "unpaid", label: "Unpaid", empty: "No unpaid orders. Close this and tap an item to start one." },
  { value: "paid", label: "Paid", empty: "No paid orders yet. An order shows here once it is paid; open one still to pay under Unpaid." },
  { value: "returned", label: "Returned", empty: "No returned orders yet." },
  { value: "discarded", label: "Discarded", empty: "No discarded orders." },
  { value: "void", label: "Voided", empty: "No voided orders." },
];

export function OrdersBrowser({ currentId, onOpen, onPending = () => {}, filter: sessionFilter, onFilterChange }: { currentId: OrderId | undefined; onOpen: (orderId: OrderId) => void; onPending?: (pending: boolean) => void; filter?: OrderFilter; onFilterChange?: (filter: OrderFilter) => void }) {
  const [localFilter, setLocalFilter] = useState<OrderFilter>("unpaid");
  const filter = sessionFilter ?? localFilter;
  const setFilter = onFilterChange ?? setLocalFilter;
  const [restoring, setRestoring] = useState<OrderId | null>(null);
  return (
    <div className="grid gap-3">
      {restoring ? <InlineErrorBoundary resetKey={restoring} message="Couldn't review this order. Try again."><OrderLifecycle key={restoring} orderId={restoring} onPending={onPending} onDone={() => setRestoring(null)} onOpen={onOpen} /></InlineErrorBoundary> : <>
      <ToggleGroup variant="segmented" tone="subtle" value={filter} onValueChange={setFilter} aria-label="Show orders" className="flex-wrap justify-self-start">
        {FILTERS.map((f) => <ToggleGroupItem key={f.value} value={f.value} >{f.label}</ToggleGroupItem>)}
      </ToggleGroup>
      <OrderNumberLookup onOpen={onOpen} />
      {filter === "discarded" ? <p className="text-xs text-muted-foreground">Restore… checks for rows now on another order first.</p> : null}
      <InlineErrorBoundary key={filter} message="Couldn't load orders. Check your connection and try again.">
        {filter === "paid" ? <PaidOrders currentId={currentId} onOpen={onOpen} /> : <OrdersList filter={filter} currentId={currentId} onOpen={onOpen} onRestore={setRestoring} />}
      </InlineErrorBoundary>
      </>}
    </div>
  );
}

const PAGE = 20;

type PaidSearch = { date?: string; amount?: number; name?: string };

/** What the box holds: an exact amount ("1,200" or "450.50"), else part of a name. */
function paidSearch(text: string): PaidSearch {
  const typed = text.trim().replace(/^฿\s*/, "").replaceAll(",", "");
  if (/^\d{1,7}(\.\d{1,2})?$/.test(typed)) return { amount: Math.round(Number(typed) * 100) };
  return text.trim().length >= 2 ? { name: text.trim() } : {};
}

/** Paid bills with the two days staff ask for and one box. A cashier's are today's, as every read of theirs is. */
function PaidOrders({ cashier = false, currentId, onOpen }: { cashier?: boolean; currentId: OrderId | undefined; onOpen: (orderId: OrderId) => void }) {
  const today = useResortBusinessDate();
  const [day, setDay] = useState<"" | "today" | "yesterday">("");
  const [text, setText] = useState("");
  const search = paidSearch(useDeferredValue(text));
  const date = cashier || day === "today" ? today : day === "yesterday" ? resortTodayIso(resortMidnight(today) - DAY_MS) : undefined;
  const paid = date || search.amount !== undefined || search.name ? { ...search, ...(date ? { date } : {}) } : undefined;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {cashier ? null : (
          <ToggleGroup variant="segmented" tone="subtle" value={day} onValueChange={(next: "" | "today" | "yesterday") => setDay(next)} aria-label="Paid on">
            <ToggleGroupItem value="today">Today</ToggleGroupItem>
            <ToggleGroupItem value="yesterday">Yesterday</ToggleGroupItem>
          </ToggleGroup>
        )}
        <Input value={text} onChange={(event) => setText(event.target.value)} aria-label="Find a paid bill by amount or name" placeholder="Amount or name" className="h-11 min-w-40 flex-1" />
      </div>
      <OrdersList filter="paid" paid={paid} currentId={currentId} onOpen={onOpen} />
    </div>
  );
}

function OrdersList({ filter, paid, currentId, onOpen, onRestore = () => {} }: { filter: OrderFilter; paid?: PaidSearch; currentId: OrderId | undefined; onOpen: (orderId: OrderId) => void; onRestore?: (id: OrderId) => void }) {
  // Both answer the same rows; only one of the two is asked.
  const all = usePaginatedQuery(api.pos.orders.listOrders, paid ? "skip" : { filter }, { initialNumItems: 20 });
  const found = usePaginatedQuery(api.pos.orders.listPaidOrders, paid ?? "skip", { initialNumItems: 20 });
  const { results, status, loadMore } = paid ? found : all;
  const waiting = useWaitingBills(currentId, onOpen, filter === "unpaid");
  const rest = results.filter((row) => !waiting.ids.has(row._id));
  const currentRow = useCurrentRowInView(results.some(row => row._id === currentId));
  if (status === "LoadingFirstPage") return <Spinner label="Loading orders" />;
  if (!results.length && !waiting.list && status === "Exhausted") return <p className="text-sm text-muted-foreground">{paid ? "No paid bill matches." : FILTERS.find((f) => f.value === filter)!.empty}</p>;
  return (
    <div className="grid gap-2">
      {!results.length && filter === "returned" && status === "CanLoadMore" ? <p className="text-sm text-muted-foreground">No returns in these orders. Load older orders to keep looking.</p> : null}
      {!results.length && paid && status === "CanLoadMore" ? <p className="text-sm text-muted-foreground">Nothing among the latest bills. Load more to look further back.</p> : null}
      {waiting.list}
      <ul ref={currentRow} className="max-h-[55dvh] divide-y divide-border overflow-y-auto" aria-label={`${FILTERS.find((f) => f.value === filter)!.label} orders`}>
        {rest.map((row) => (
          // Discard is in the open order's ⋯.
          <Row
            key={row._id}
            href={orderPath(row._id)}
            onClick={opensInPlace(() => onOpen(row._id))}
            current={row._id === currentId}
            title={<span className="block truncate font-semibold">
              {row.title}
              {row._id === currentId ? <Badge variant="secondary" className="ml-2 font-medium">Current</Badge> : null}
            </span>}
            subtitle={<>
              <span className="flex min-w-0 flex-wrap gap-x-1">
                <span className="min-w-0 truncate">{row.customerName ?? "No customer"}</span>
                {row.bookingReference && <span className="break-all">{row.bookingReference}{row.otherBookings ? ` +${row.otherBookings}` : ""}</span>}
              </span>
              {billWords(row) ? <span className="block truncate text-foreground">{billWords(row)}</span> : null}
              <span className="block">
                {row.itemCount} {row.itemCount === 1 ? "item" : "items"} · {filter === "paid" ? (row.paidAt ? `Paid ${orderTime(row.paidAt)}` : "Payment time unavailable") : `Updated ${orderTime(row.updatedAt)}`}{filter === "paid" && row.paidAt && row.updatedAt > row.paidAt ? ` · Updated ${orderTime(row.updatedAt)}` : ""}
                {row.receiptNumber !== undefined ? ` · ${formatReceiptNumber(row.receiptNumber)}` : ""}
              </span>
              {row.discarded ? <span className="block">Discarded {orderTime(row.discarded.at)} · {row.discarded.by ?? "Unknown"}{row.discarded.reason ? ` · ${row.discarded.reason}` : ""}</span> : null}
            </>}
            meta={<span className="flex items-center gap-2">
              <span>
                {row.state === "unpaid" ? null : <span className="block text-xs text-muted-foreground">{row.state === "paid" ? "Paid" : row.state === "discarded" ? "Discarded" : "Voided"}</span>}
                <span className={cn("block text-sm font-semibold font-sans tabular-nums", row.state === "void" && "text-muted-foreground line-through")}>
                  {formatMoney(row.state === "unpaid" ? row.due : row.total, row.currency)}
                </span>
                {row.refundedAmountSatang ? <span className="block text-xs text-muted-foreground font-sans tabular-nums">Refunded {formatMoney(row.refundedAmountSatang, row.currency)}</span> : null}
              </span>
              {/* The row itself opens the order. */}
              <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
            </span>}
            trailing={row.state === "discarded" ? (
              <Button variant="outline" size="sm" className="h-auto min-h-11 max-w-28 whitespace-normal" aria-label={`Restore ${row.title}`} onClick={() => onRestore(row._id)}>
                Restore…
              </Button>
            ) : null}
          />
        ))}
      </ul>
      {status === "CanLoadMore" || status === "LoadingMore" ? (
        <Button variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(PAGE)}>
          {status === "LoadingMore" ? <Spinner label="Loading more orders" className="text-current" /> : null}
          Load more
        </Button>
      ) : null}
    </div>
  );
}
