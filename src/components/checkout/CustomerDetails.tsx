import type { AppHref } from "@/platform/href";
import { CONTACT_NOT_SHOWN } from "convex/shared/customerPermissions";
import { useQuery, usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ArrowLeft } from "lucide-react";
import { useDeferredValue, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { formatMoney } from "@/shared/format";
import { canOpenCustomers } from "@/components/admin/admin-access";
import { contactLabel, customerPath } from "@/components/admin/customers/customer-ui";
import { PageLink } from "@/components/admin/customers/PageLink";
import Link from "@/platform/link";
import { customerPhoneError, maskContact } from "convex/shared/phone";
import { useStaffAccess } from "@/components/admin/staff-access";
import { errorText } from "@/shared/format/errors";
import { MergePicture } from "./MergePicture";
import { newAttemptKey } from "./pay-desk";
import type { CheckoutActions, CustomerDetail, CustomerId, CustomerPage, OrderId, NewCustomer } from "./types";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useCustomerPage } from "./customer-page";
import { useCheckoutActions } from "./checkout-actions";
import { historyTime } from "./OrderHistory";
import { InlineErrorBoundary } from "./ErrorBoundary";
import { mergeStoppedMessage } from "convex/shared/customerMerge";

export function CustomerDetails({ customerId, onBack, onOpen, onOpenOrder, onPending }: {
  customerId: CustomerId; onBack: () => void; onOpen: (id: CustomerId) => void; onOpenOrder?: (id: OrderId) => void; onPending: (pending: boolean) => void;
}) {
  const profile = useQuery(api.pos.customers.getCustomer, useForToday({ customerId }));
  return <>
    <DialogHeader><DialogTitle>Customer details</DialogTitle><DialogDescription>Correct this profile without creating a duplicate. Issued receipts keep their original details.</DialogDescription></DialogHeader>
    {profile === undefined ? <Spinner label="Loading customer" /> : profile === null ? <p role="alert">Customer not found.</p> : <Profile key={customerId} profile={profile} onBack={onBack} onOpen={onOpen} onOpenOrder={onOpenOrder} onPending={onPending} />}
    {!profile ? <Button variant="ghost" className="-ml-4 justify-self-start" onClick={onBack}>Back to customers</Button> : null}
  </>;
}

/** One customer write at a time, with its pending, error and success states. Resolves true on success. */
export function useCustomerWrite(onPending: (pending: boolean) => void = () => {}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  async function write(task: () => Promise<unknown>, success: string) {
    if (busy.current) return false;
    busy.current = true; setPending(true); onPending(true); setError(""); setNotice("");
    try { await task(); setNotice(success); return true; }
    catch (err) { setError(errorText(err, "Couldn't save this customer. Your details are kept; try again.")); return false; }
    finally { busy.current = false; setPending(false); onPending(false); }
  }
  return { pending, error, notice, setError, write };
}

/** A merge into or out of this profile: how far it got, and Resume while it runs. */
export function MergeProgress({ profile, pending, onResume }: { profile: CustomerDetail; pending: boolean; onResume: () => void }) {
  if (!profile.mergeProgress) return null;
  return <div role="status" className="grid gap-2 text-sm">
    {profile.mergeProgress.status === "running" && profile.mergeProgress.stopped ? (
      <p className="font-medium text-destructive">{mergeStoppedMessage(profile.mergeProgress.stopped)}</p>
    ) : null}
    <p>{profile.mergeProgress.status === "completed" ? "Merge completed" : profile.mergeProgress.stopped ? "Merge stopped" : "Merge in progress"} · {profile.mergeProgress.movedOrders} order references{profile.mergeProgress.movedBookings ? ` and ${profile.mergeProgress.movedBookings} stays` : ""} moved.</p>
    {profile.mergeProgress.status === "running" ? <><p>The source is frozen. Remaining references will move in bounded batches; issued receipts stay unchanged. If progress stops, resume safely.</p><Button variant="secondary" className="justify-self-start" disabled={pending} onClick={onResume}>Resume merge</Button></> : null}
  </div>;
}

function Profile({ profile, onBack, onOpen, onOpenOrder, onPending }: { profile: CustomerDetail; onBack: () => void; onOpen: (id: CustomerId) => void; onOpenOrder?: (id: OrderId) => void; onPending: (pending: boolean) => void }) {
  const actions = useCheckoutActions();
  const [mode, setMode] = useState<"view" | "edit" | "merge">("view");
  const { pending, error, notice, setError, write: save } = useCustomerWrite(onPending);
  const write = async (task: () => Promise<unknown>, success: string) => { if (await save(task, success)) setMode("view"); };
  // The server sends the contact masked to someone who may not read it, and refuses their edit.
  const masked = "contact" in profile;
  const fullProfile = canOpenCustomers(useStaffAccess());
  const fullLink = (href: AppHref) => <ButtonLink href={href} variant="link" className="h-auto min-h-11 justify-self-start p-0">Open full profile</ButtonLink>;
  return <div className="grid gap-4" aria-busy={pending}>
    <Button variant="ghost" className="-ml-4 justify-self-start" disabled={pending} onClick={mode === "view" ? onBack : () => { setMode("view"); setError(""); }}> {mode === "view" ? "Back to customers" : "Cancel"}</Button>
    {notice ? <p role="status" className="text-sm">{notice}</p> : null}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    <MergeProgress profile={profile} pending={pending} onResume={() => void write(async () => { const { stopped } = await actions.resumeCustomerMerge({ sourceId: profile._id }); if (stopped) throw new Error(stopped); }, "Merge progress refreshed.")} />
    {profile.mergedInto ? <><p className="text-sm">This profile was merged. Its identity and history are retained.</p><Button disabled={pending} onClick={() => onOpen(profile.mergedInto!)}>Open kept customer</Button></> : null}
    {mode === "edit" ? <EditCustomer profile={profile} pending={pending} onSave={(form, expectedRevision) => write(() => actions.updateCustomer({ customerId: profile._id, expectedRevision, ...form }), "Customer saved.")} /> : mode === "merge" ? <MergeCustomer source={profile} pending={pending} onMerge={args => write(() => actions.mergeCustomers(args), args.sourceId === profile._id ? "Merge started. Check progress below, then open the kept customer to continue." : "Merge started. Progress is shown on the archived profile.")} /> : <>
      <div className="grid gap-1 text-sm [overflow-wrap:anywhere]">
        <p className="font-semibold">{profile.name}</p>{masked ? <p className="text-muted-foreground">{CONTACT_NOT_SHOWN}</p> : <><p>{profile.phone || "No phone"}</p><p>{profile.email || "No email"}</p></>}
        {profile.notes ? <p className="mt-2 whitespace-pre-wrap">{profile.notes}</p> : null}
        {profile.archivedAt ? <p className="mt-2 text-muted-foreground">Archived · hidden from active customer search</p> : null}
      </div>
      {!profile.mergedInto ? <div className="-ml-4 flex flex-wrap gap-1">
        {masked ? null : <Button variant="ghost" disabled={pending} onClick={() => setMode("edit")}>Edit profile</Button>}
        <Button variant="ghost" disabled={pending} onClick={() => void write(() => actions.setCustomerArchived({ customerId: profile._id, expectedRevision: profile.revision, archived: !profile.archivedAt }), profile.archivedAt ? "Customer restored." : "Customer archived.")}>{profile.archivedAt ? "Restore customer" : "Archive customer"}</Button>
        <Button variant="ghost" disabled={pending} onClick={() => setMode("merge")}>Merge into another profile…</Button>
      </div> : null}
      <PageLink target={{ customerId: profile._id }} off={fullProfile ? fullLink(customerPath(profile._id)) : null}>{fullLink}</PageLink>
      <InlineErrorBoundary resetKey={profile._id} message="Couldn't load customer orders. Try again."><CustomerOrders customerId={profile._id} onOpenOrder={onOpenOrder} /></InlineErrorBoundary>
      <InlineErrorBoundary resetKey={profile._id} message="Couldn't load customer history. Try again."><CustomerHistory customerId={profile._id} /></InlineErrorBoundary>
    </>}
  </div>;
}

/** `onCancel` adds Cancel beside Save; `focus` starts on Notes, for "Add notes". */
export function EditCustomer({ profile, pending, onSave, onCancel, focus }: { profile: CustomerDetail; pending: boolean; onSave: (form: NewCustomer, expectedRevision: number) => Promise<void>; onCancel?: () => void; focus?: "notes" }) {
  const [form, setForm] = useState<NewCustomer>({ name: profile.name, phone: profile.phone ?? "", email: profile.email ?? "", notes: profile.notes ?? "" });
  const revision = useRef(profile.revision);
  const [error, setError] = useState("");
  const set = (field: keyof NewCustomer, value: string) => setForm({ ...form, [field]: value });
  function submit(event: FormEvent) {
    event.preventDefault();
    const invalid = form.phone?.trim() !== profile.phone?.trim() ? customerPhoneError(form.phone) : undefined;
    setError(invalid ?? "");
    if (!invalid) void onSave(form, revision.current);
  }
  return <form onSubmit={submit} className="grid gap-3">
    <div className="grid gap-2"><Label htmlFor="customer-edit-name">Name</Label><Input id="customer-edit-name" required maxLength={120} value={form.name} onChange={e => set("name", e.target.value)} disabled={pending} autoFocus={focus !== "notes"} /></div>
    <div className="grid gap-2"><Label htmlFor="customer-edit-phone">Phone (optional)</Label><Input id="customer-edit-phone" type="tel" maxLength={40} value={form.phone} onChange={e => set("phone", e.target.value)} disabled={pending} /></div>
    <div className="grid gap-2"><Label htmlFor="customer-edit-email">Email (optional)</Label><Input id="customer-edit-email" type="email" maxLength={200} value={form.email} onChange={e => set("email", e.target.value)} disabled={pending} /></div>
    <div className="grid gap-2"><Label htmlFor="customer-edit-notes">Notes (optional)</Label><Textarea id="customer-edit-notes" maxLength={1000} value={form.notes} onChange={e => set("notes", e.target.value)} disabled={pending} autoFocus={focus === "notes"} /></div>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    <div className={onCancel ? "flex justify-end gap-2" : "grid"}>
      {onCancel ? <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>Cancel</Button> : null}
      <Button type="submit" disabled={pending || !form.name.trim()}>{pending ? "Saving…" : "Save customer"}</Button>
    </div>
  </form>;
}

function More({ page, label }: { page: CustomerPage<unknown>; label: string }) {
  if (page.status !== "CanLoadMore" && page.status !== "LoadingMore") return null;
  return <Button variant="ghost" disabled={page.status === "LoadingMore"} onClick={() => page.loadMore(20)}>{page.status === "LoadingMore" ? "Loading…" : label}</Button>;
}

const ORDER_STATE = { unpaid: "Unpaid", paid: "Paid", void: "Void", discarded: "Discarded" } as const;

/**
 * Each order is one 44px row. An order this person may open is a whole-row link (`orderHref`, the
 * standalone profile) or button (`onOpenOrder`, Checkout's dialog).
 */
function CustomerOrders({ customerId, onOpenOrder, orderHref, headingClassName }: { customerId: CustomerId; onOpenOrder?: (id: OrderId) => void; orderHref?: (id: OrderId) => AppHref; headingClassName?: string }) {
  const page = usePaginatedQuery(api.pos.customers.listCustomerOrders, { customerId }, { initialNumItems: 20 });
  return <section aria-label="Customer orders" className="grid gap-2"><h3 className={`font-semibold ${headingClassName ?? ""}`}>Orders</h3>
    {page.status === "LoadingFirstPage" ? <Spinner label="Loading customer orders" /> : null}
    {page.results.length === 0 && page.status === "Exhausted" ? <p className="text-sm text-muted-foreground">No orders linked to this profile.</p> : null}
    <ul className="divide-y divide-border">{page.results.map(order => {
      const content = <>
        <span className="flex min-w-0 flex-wrap items-center gap-2"><span className="font-medium">{order.title}</span><Badge variant={order.state === "unpaid" && !order.empty ? "outline" : "muted"}>{order.empty ? "Empty" : ORDER_STATE[order.state]}</Badge></span>
        <span className="text-right tabular-nums [overflow-wrap:anywhere]">{order.empty ? <span className="text-muted-foreground">No items</span> : order.state === "unpaid" ? <><span className="text-xs text-muted-foreground">Bill total </span>{formatMoney(order.total, order.currency)}</> : formatMoney(order.total, order.currency)}</span>
      </>;
      const row = "flex min-h-11 w-full items-center justify-between gap-3 px-2 py-2 text-left text-sm";
      const open = `${row} rounded-md hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring`;
      return <li key={order._id}>{order.canOpen && orderHref ? <Link href={orderHref(order._id)} className={open}>{content}</Link>
        : order.canOpen && onOpenOrder ? <button type="button" className={open} onClick={() => onOpenOrder(order._id)}>{content}</button>
        : <div className={row}>{content}</div>}</li>;
    })}</ul><More page={page} label="Load more customer orders" />
  </section>;
}

function businessFields(value: unknown, previous?: unknown): string {
  if (!value || typeof value !== "object") return "";
  const record = { ...(value as Record<string, unknown>) };
  if (previous && typeof previous === "object") for (const key of ["phone", "email", "notes"]) {
    if (key in previous && !Object.hasOwn(record, key)) record[key] = null;
  }
  const labels: Record<string, string> = { name: "Name", phone: "Phone", email: "Email", notes: "Notes", archived: "Archived", sourceId: "Source reference", destinationId: "Kept reference", movedOrders: "Orders moved", movedBookings: "Stays moved", tag: "Tag" };
  const fields = Object.entries(labels).filter(([key]) => Object.hasOwn(record, key)).map(([key, label]) => `${label}: ${record[key] === null || record[key] === undefined || record[key] === "" ? "Cleared" : typeof record[key] === "boolean" ? record[key] ? "Yes" : "No" : String(record[key])}`);
  for (const [key, label] of [["source", "Source"], ["destination", "Kept customer"]]) {
    const details = businessFields(record[key]);
    if (details) fields.push(`${label}: ${details}`);
  }
  return fields.join(" · ");
}

export function CustomerHistory({ customerId, heading: Heading = "h3" }: { customerId: CustomerId; heading?: "h3" | "h4" }) {
  const page = usePaginatedQuery(api.pos.customers.customerHistory, { customerId }, { initialNumItems: 20 });
  return <section aria-label="Customer history" className="grid gap-2"><Heading className="font-semibold">History</Heading>
    <p className="text-xs text-muted-foreground">History begins when recording was enabled; earlier changes may not be listed.</p>
    {page.status === "LoadingFirstPage" ? <Spinner label="Loading customer history" /> : null}
    {page.results.length === 0 && page.status === "Exhausted" ? <p className="text-sm text-muted-foreground">No recorded changes yet.</p> : null}
    <ol className="grid gap-3">{page.results.map(entry => <li key={entry._id} className="text-sm [overflow-wrap:anywhere]"><p className="capitalize">{entry.kind.replaceAll("_", " ")} · Recorded {historyTime(entry.recordedAt)}</p><p className="text-xs text-muted-foreground">{entry.actor} · Effective {historyTime(entry.effectiveAt)} · Bangkok</p>{entry.reason ? <p>{entry.reason}</p> : null}{businessFields(entry.before) ? <p className="mt-1 whitespace-pre-wrap text-xs">Before: {businessFields(entry.before)}</p> : null}{businessFields(entry.after, entry.before) ? <p className="mt-1 whitespace-pre-wrap text-xs">After: {businessFields(entry.after, entry.before)}</p> : null}</li>)}</ol><More page={page} label="Load more customer history" />
  </section>;
}

type MergeArgs = Parameters<CheckoutActions["mergeCustomers"]>[0];

export function MergeCustomer({ source, pending, onMerge }: { source: CustomerDetail; pending: boolean; onMerge: (args: MergeArgs) => Promise<void> }) {
  // Duplicates usually share the name, so the search starts with it.
  const [query, setQuery] = useState(source.name);
  const [destinationId, setDestinationId] = useState<CustomerId | null>(null);
  const deferred = useDeferredValue(query);
  const page = useCustomerPage(deferred, false);
  const search = useRef<HTMLInputElement>(null);
  const review = useRef<HTMLDivElement>(null);
  // The list makes room for the two profiles; the keyboard follows, there and back.
  const choose = (id: CustomerId | null) => { flushSync(() => setDestinationId(id)); (id ? review : search).current?.focus(); };
  return <div className="grid gap-3">
    <h3 className="font-semibold">Choose the profile to keep</h3>
    <p className="text-sm">{destinationId ? "" : `“${source.name}” will be archived and its orders moved to the profile you choose. `}Names and contact matches do not prove these are the same person.</p>
    {destinationId ? <div ref={review} tabIndex={-1} className="grid gap-3 outline-none">
      <Button type="button" variant="ghost" className="-ml-4 h-auto min-h-11 justify-self-start whitespace-normal text-left" disabled={pending} onClick={() => choose(null)}><ArrowLeft aria-hidden className="size-4" /> Choose another profile</Button>
      <InlineErrorBoundary resetKey={destinationId} message="Couldn't load the kept customer. Retry before reviewing the merge."><MergeReview key={destinationId} source={source} destinationId={destinationId} pending={pending} onMerge={onMerge} /></InlineErrorBoundary>
    </div> : <>
      <Input ref={search} aria-label="Find customer to keep" value={query} onChange={e => setQuery(e.target.value)} placeholder="Name, exact phone or email" disabled={pending} />
      <ul className="grid max-h-72 divide-y divide-border overflow-y-auto">{page.results.filter(c => c._id !== source._id && !c.mergedInto).map(c => <li key={c._id}><Button className="h-auto min-h-11 w-full justify-start whitespace-normal px-2 text-left" variant="ghost" disabled={pending} onClick={() => choose(c._id)}>{c.name} · {contactLabel(c.contact ?? maskContact(c.phone, c.email))}</Button></li>)}</ul>
      {page.status === "LoadingFirstPage" ? <Spinner label="Finding customers" /> : null}<More page={page} label="Load more merge candidates" />
    </>}
  </div>;
}

function MergeReview({ source, destinationId, pending, onMerge }: { source: CustomerDetail; destinationId: CustomerId; pending: boolean; onMerge: (args: MergeArgs) => Promise<void> }) {
  const destination = useQuery(api.pos.customers.getCustomer, { customerId: destinationId });
  if (destination === undefined) return <Spinner label="Loading kept profile" />;
  if (!destination || destination.archivedAt || destination.mergedInto) return <p role="alert">This profile is no longer available. Choose another customer.</p>;
  return <ReviewedMerge source={source} destination={destination} pending={pending} onMerge={onMerge} />;
}

/** `source` is the open profile and `destination` the one chosen; `swapped` keeps the open one instead. */
function ReviewedMerge({ source, destination, pending, onMerge }: { source: CustomerDetail; destination: CustomerDetail; pending: boolean; onMerge: (args: MergeArgs) => Promise<void> }) {
  const [reviewed] = useState(() => ({ source, destination }));
  const [swapped, setSwapped] = useState(false);
  const [reason, setReason] = useState("");
  const [attempted, setAttempted] = useState(false);
  const attempt = useRef<MergeArgs | null>(null);
  const changed = source.revision !== reviewed.source.revision || destination.revision !== reviewed.destination.revision;
  const [archived, kept] = swapped ? [reviewed.destination, reviewed.source] : [reviewed.source, reviewed.destination];
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || (!attempt.current && (changed || !reason.trim()))) return;
    if (!attempt.current) {
      attempt.current = { sourceId: archived._id, destinationId: kept._id, sourceRevision: archived.revision, destinationRevision: kept.revision, reason, idempotencyKey: newAttemptKey() };
      setAttempted(true);
    }
    await onMerge(attempt.current);
  }
  return <form className="grid gap-3" onSubmit={e => void submit(e)}>
    {/* An archived profile can't be kept: the merge refuses it until it is restored. */}
    <MergePicture archived={archived} kept={kept} disabled={pending || attempted} onSwap={reviewed.source.archivedAt ? undefined : () => setSwapped(!swapped)} />
    <p className="text-sm"><strong>This cannot be undone here.</strong> Large histories move in resumable batches. The source is frozen immediately; progress is shown on its retained profile.</p>
    {changed && !attempted ? <p role="alert" className="text-sm text-destructive">A profile changed. Cancel and review both profiles again before merging.</p> : null}
    <Label htmlFor="customer-merge-reason">Why are these the same customer?</Label><Textarea id="customer-merge-reason" required maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} disabled={pending || attempted} />
    <Button type="submit" disabled={pending || (!attempted && (changed || !reason.trim()))}>{pending ? "Merging…" : attempted ? "Retry same merge" : "Merge into kept customer"}</Button>
  </form>;
}
