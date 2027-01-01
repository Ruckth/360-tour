import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Building2, Check, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { EmptyState, SearchBox, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { PHONE_LIST } from "./phone-list";
import { PurchasingForm } from "./PurchasingForm";
import { PostWarning } from "./PostWarning";
import { useKeptPost } from "./use-kept-post";
import { STOCK_TABLE } from "./stock-table";
import { Callout, EditorSheet, NoticeBar, useNotice } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { formatNumber } from "@/shared/format";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { PurchaseEventHistory } from "./PurchaseEventHistory";
import { parseStockError, rejectReasonLabel, STOCK_PAGE_SIZE, SUPPLIER_STATUS_META } from "./stock-format";
import { supplierActivityHref } from "./purchasing-location";
import type { SupplierStatus } from "./stock-types";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { suppliersArgs } from "./ask-stock-pages";
import { useKeptPaginatedQuery } from "@/shared/convex/kept-queries";

export type SupplierRow = FunctionReturnType<typeof api.commerce.purchasing.suppliers>["page"][number];

/**
 * Inline supplier selector dialog with live search and quick inline creation for buyers.
 */
export function SupplierPickerField({
  branchId,
  value,
  selectedName,
  canCreate = false,
  required = false,
  disabled = false,
  onChange,
}: {
  branchId: Id<"branches">;
  value: Id<"suppliers"> | null;
  selectedName?: string;
  canCreate?: boolean;
  required?: boolean;
  disabled?: boolean;
  onChange: (supplier: { id: Id<"suppliers">; name: string; leadTimeDays?: number } | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search.trim(), 200);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newContact, setNewContact] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [confirmSimilar, setConfirmSimilar] = useState(false);
  const posting = useKeptPost({ prefix: "sup-add", entry: [newName, newContact, newPhone, newEmail, confirmSimilar], saving, setSaving });
  const addSupplier = useMutation(api.commerce.purchasing.addSupplier);
  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.purchasing.suppliers,
    open
      ? { branchId, status: "active", ...(debounced ? { search: debounced } : {}) }
      : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );

  async function handleQuickAdd(event: FormEvent) {
    event.preventDefault();
    // React passes a dialog's submit on to the form it was opened from, which would post that receipt or order.
    event.stopPropagation();
    setError("");
    if (posting.resend()) return;
    if (!newName.trim()) {
      setError("Enter a supplier name.");
      return;
    }
    const args = {
      branchId,
      name: newName.trim(),
      contactName: newContact.trim() || undefined,
      phone: newPhone.trim() || undefined,
      email: newEmail.trim() || undefined,
      confirmSimilar,
    };
    await posting.send({
      post: (operationKey) => addSupplier({ ...args, operationKey }),
      done: (res) => {
        onChange({ id: res.id as Id<"suppliers">, name: args.name });
        setSaving(false);
        setAdding(false);
        setNewName("");
        setNewContact("");
        setNewPhone("");
        setNewEmail("");
        setOpen(false);
      },
      refused: (cause) => setError(parseStockError(cause, "Could not add supplier.").message),
    });
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => setOpen(true)}
          className="min-w-0 flex-1 justify-start text-left font-normal"
        >
          <Building2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className={cn("min-w-0 truncate", !value && "text-muted-foreground")}>
            {selectedName || (value ? "Selected supplier" : required ? "Choose supplier…" : "Optional supplier…")}
          </span>
        </Button>
        {value && !required ? (
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(null)}>
            Clear
          </Button>
        ) : null}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{adding ? "Add supplier" : "Choose supplier"}</DialogTitle>
            <DialogDescription>
              {adding
                ? "Create an active supplier record to use immediately on orders."
                : "Select an active supplier or add a new one."}
            </DialogDescription>
          </DialogHeader>

          {adding ? (
            <form onSubmit={handleQuickAdd} className="grid gap-3" data-enter-submits>
              {error ? (
                <p role="alert" className="text-xs font-medium text-destructive">
                  {error}
                </p>
              ) : null}
              {posting.warning ? <PostWarning>{posting.warning}</PostWarning> : null}
              <div className="grid gap-1.5">
                <Label htmlFor="quick-sup-name">Supplier name</Label>
                <Input
                  id="quick-sup-name"
                  value={newName}
                  onChange={(event) => { setConfirmSimilar(false); setNewName(event.target.value); }}
                  placeholder="e.g. Siam Wellness Supply"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="quick-sup-contact">Contact name (optional)</Label>
                  <Input
                    id="quick-sup-contact"
                    value={newContact}
                    onChange={(event) => setNewContact(event.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="quick-sup-phone">Phone (optional)</Label>
                  <Input
                    id="quick-sup-phone"
                    type="tel"
                    autoComplete="off"
                    value={newPhone}
                    onChange={(event) => { setConfirmSimilar(false); setNewPhone(event.target.value); }}
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="quick-sup-email">Email (optional)</Label>
                <Input
                  id="quick-sup-email"
                  type="email"
                  value={newEmail}
                  onChange={(event) => { setConfirmSimilar(false); setNewEmail(event.target.value); }}
                />
              </div>
              <SimilarSuppliers activeOnly branchId={branchId} name={newName} phone={newPhone} email={newEmail}
                confirmed={confirmSimilar} onConfirm={setConfirmSimilar} onUse={(match) => {
                  onChange({ id: match._id, name: match.name, leadTimeDays: match.leadTimeDays });
                  setAdding(false);
                  setOpen(false);
                }} />
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                  Back to list
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Adding…" : "Save & select"}
                </Button>
              </div>
            </form>
          ) : (
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <SearchBox
                  value={search}
                  onChange={setSearch}
                  label="Search suppliers"
                  placeholder="Search supplier name…"
                />
                {canCreate ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setNewName(search.trim());
                      setConfirmSimilar(false);
                      setAdding(true);
                    }}
                  >
                    <Plus aria-hidden className="size-4" />
                    New
                  </Button>
                ) : null}
              </div>

              <div className="max-h-72 overflow-y-auto border-y border-border">
                {status === "LoadingFirstPage" ? (
                  <SkeletonRows label="Loading suppliers" rows={4} />
                ) : results.length === 0 ? (
                  <EmptyState compact>
                    {debounced ? `No active suppliers match “${debounced}”.` : "No active suppliers yet."}
                  </EmptyState>
                ) : (
                  <ul className="divide-y divide-border">
                    {results.map((supplier) => (
                      <li key={supplier._id}>
                        <button
                          type="button"
                          onClick={() => {
                            onChange({ id: supplier._id, name: supplier.name, leadTimeDays: supplier.leadTimeDays });
                            setOpen(false);
                          }}
                          className="flex min-h-11 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-sm transition hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-foreground">{supplier.name}</span>
                            {supplier.contactName || supplier.phone || supplier.email ? (
                              <span className="block truncate text-xs text-muted-foreground">
                                {[supplier.contactName, supplier.phone, supplier.email].filter(Boolean).join(" · ")}
                              </span>
                            ) : null}
                          </span>
                          {value === supplier._id ? <Check aria-hidden className="size-4 shrink-0" /> : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {status === "CanLoadMore" ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => loadMore(STOCK_PAGE_SIZE)}>
                  Load more suppliers
                </Button>
              ) : null}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "1 open PO · last delivery 5 Nov, 10:50 · on time 2 of 2 · 3 units rejected": only what there is. */
function supplierFacts({ openOrders, lastDeliveryAt, datedDeliveries, onTimeDeliveries, rejectedUnits }: SupplierRow) {
  return [
    lastDeliveryAt ? `Last delivery ${staffDateTime(lastDeliveryAt)}` : "No deliveries yet",
    datedDeliveries ? `on time ${onTimeDeliveries ?? 0} of ${datedDeliveries}` : null,
    rejectedUnits ? `${formatNumber(rejectedUnits)} ${rejectedUnits === 1 ? "unit" : "units"} rejected` : null,
    openOrders ? `${openOrders} open ${openOrders === 1 ? "PO" : "POs"}` : null,
  ].filter(Boolean).join(" · ");
}

/**
 * Buyer-only supplier directory: create, edit, activate/deactivate, and inspect history.
 */
export function SuppliersManagementPanel({
  branchId,
  canEdit,
}: {
  branchId: Id<"branches">;
  canEdit: boolean;
}) {
  const [statusFilter, setStatusFilter] = useState<SupplierStatus | "all">("active");
  const [search, setSearch] = useState("");
  const debounced = useDebounced(search.trim(), 200);
  const [editing, setEditing] = useState<SupplierRow | "new" | null>(null);
  const [rejectionTarget, setRejectionTarget] = useState<{ branchId: Id<"branches">; supplier: SupplierRow } | null>(null);
  const [historyTarget, setHistoryTarget] = useState<SupplierRow | null>(null);
  const { notice, show, clear } = useNotice();
  const router = useRouter();

  const { results, status, loadMore } = useKeptPaginatedQuery(
    api.commerce.purchasing.suppliers,
    { ...suppliersArgs(branchId), status: statusFilter, ...(debounced ? { search: debounced } : {}) },
    { initialNumItems: STOCK_PAGE_SIZE },
  );

  return (
    <div className="grid gap-4">
      <NoticeBar notice={notice} onClose={clear} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <SegmentedTabs
            label="Supplier status"
            value={statusFilter}
            onValueChange={setStatusFilter}
            tabs={[
              { value: "active", label: "Active" },
              { value: "inactive", label: "Inactive" },
              { value: "all", label: "All statuses" },
            ]}
          />
          <SearchBox
            value={search}
            onChange={setSearch}
            label="Search suppliers"
            placeholder="Search supplier name…"
          />
        </div>
        {canEdit ? (
          <Button type="button" onClick={() => setEditing("new")}>
            <Plus aria-hidden className="size-4" />
            Add supplier
          </Button>
        ) : null}
      </div>

      {!canEdit ? (
        <Callout tone="info">
          Supplier contact details and editing are limited to buyers. Issued orders retain the supplier snapshot they used.
        </Callout>
      ) : null}

      <Card className={cn("@container/suppliers overflow-hidden", PHONE_LIST)}>
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label="Loading suppliers" rows={4} />
        ) : results.length === 0 ? (
          <EmptyState compact>
            {debounced ? `No ${statusFilter === "all" ? "" : statusFilter + " "}suppliers match “${debounced}”.` : `No ${statusFilter === "all" ? "" : statusFilter + " "}suppliers yet.`}
          </EmptyState>
        ) : (
          <table className={STOCK_TABLE.table}>
            <thead className={STOCK_TABLE.head}>
              <tr>
                <th scope="col" className={STOCK_TABLE.th}>Supplier</th>
                <th scope="col" className={STOCK_TABLE.th}>Contact</th>
                <th scope="col" className={STOCK_TABLE.th}>Deliveries</th>
                <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Actions</th>
              </tr>
            </thead>
            <tbody className={STOCK_TABLE.body}>
              {results.map((supplier) => (
                <tr key={supplier._id} className={cn(STOCK_TABLE.row, "max-lg:relative")}>
                  <td data-label="Supplier" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "max-lg:pe-28 @max-[17rem]/suppliers:pe-0")}>
                    <span className="font-medium text-foreground">{supplier.name}</span>
                    {supplier.note ? (
                      <span className="block text-xs text-muted-foreground">{supplier.note}</span>
                    ) : null}
                  </td>
                  <td data-label="Contact" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "text-xs text-muted-foreground max-lg:before:hidden")}>
                    <div className="grid">
                      {supplier.contactName}
                      {supplier.phone && <a className="underline" href={`tel:${supplier.phone.replace(/[^+0-9]/g, "")}`}>{supplier.phone}</a>}
                      {supplier.email && <a className="underline" href={`mailto:${encodeURIComponent(supplier.email)}`}>{supplier.email}</a>}
                      {!supplier.contactName && !supplier.phone && !supplier.email && "—"}
                    </div>
                  </td>
                  <td data-label="Deliveries" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "max-lg:before:hidden")}>
                    {statusFilter === "active" ? null : <StatusBadge {...SUPPLIER_STATUS_META[supplier.status]} />}
                    <p className="text-xs text-muted-foreground tabular-nums">{supplierFacts(supplier)}</p>
                  </td>
                  <td className={cn(STOCK_TABLE.cell, "max-lg:absolute max-lg:end-1 max-lg:top-0 @max-[17rem]/suppliers:static lg:text-right")}>
                    <div className="flex items-center gap-1 lg:justify-end">
                      {canEdit ? <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${supplier.name}`} onClick={() => setEditing(supplier)}>Edit</Button> : null}
                      <MoreMenu label={`More about ${supplier.name}`} items={[
                        { label: "View orders", onSelect: () => router.push(supplierActivityHref("orders", supplier._id)) },
                        { label: "View receipts", onSelect: () => router.push(supplierActivityHref("receipts", supplier._id)) },
                        { label: "Rejection reasons", onSelect: () => setRejectionTarget({ branchId, supplier }) },
                        { label: "History", onSelect: () => setHistoryTarget(supplier), hidden: !canEdit },
                      ]} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" onClick={() => loadMore(STOCK_PAGE_SIZE)}>
            Load more suppliers
          </Button>
        </div>
      ) : null}

      {editing ? (
        <SupplierEditorSheet
          key={editing === "new" ? "new" : editing._id}
          branchId={branchId}
          supplier={editing === "new" ? null : (results.find((row) => row._id === editing._id) ?? editing)}
          onUse={(match) => {
            setStatusFilter("all");
            setSearch(match.name);
            setEditing(match);
          }}
          onClose={() => setEditing(null)}
          onSaved={(requested) => {
            setEditing(null);
            show(requested ? "Deactivation request recorded in supplier history." : "Supplier saved.", "success");
          }}
        />
      ) : null}

      {rejectionTarget?.branchId === branchId && (
        <SupplierRejectionDialog branchId={branchId} supplier={rejectionTarget.supplier}
          onClose={() => setRejectionTarget(null)} />
      )}
      {historyTarget ? (
        <SupplierHistorySheet
          branchId={branchId}
          supplier={historyTarget}
          onClose={() => setHistoryTarget(null)}
        />
      ) : null}
    </div>
  );
}

function SupplierRejectionDialog({ branchId, supplier, onClose }: {
  branchId: Id<"branches">; supplier: SupplierRow; onClose: () => void;
}) {
  const summary = useQuery(api.commerce.purchasing.supplierRejectionSummary, {
    branchId,
    supplierId: supplier._id,
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Rejection reasons</DialogTitle>
          <DialogDescription>{supplier.name} · Selected branch</DialogDescription>
        </DialogHeader>
        {summary === undefined ? (
          <SkeletonRows label="Loading rejection reasons" rows={3} />
        ) : (
          <div className="grid gap-3 text-sm">
            <p className="text-muted-foreground">
              Rejected units across the {summary.receiptsScanned} most recent receipts reviewed.
            </p>
            {summary.byReason.length ? (
              <dl className="divide-y divide-border">
                {summary.byReason.map(({ reason, units }) => (
                  <div key={reason} className="flex justify-between gap-3 py-2">
                    <dt>{rejectReasonLabel(reason) ?? "No reason recorded"}</dt>
                    <dd className="tabular-nums">{units.toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
            ) : <EmptyState compact>No rejected units in these receipts.</EmptyState>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SupplierEditorSheet({
  branchId,
  supplier,
  onClose,
  onSaved,
  onUse,
}: {
  branchId: Id<"branches">;
  supplier: SupplierRow | null;
  onClose: () => void;
  onSaved: (requested: boolean) => void;
  onUse: (supplier: SupplierRow) => void;
}) {
  const addSupplier = useMutation(api.commerce.purchasing.addSupplier);
  const editSupplier = useMutation(api.commerce.purchasing.editSupplier);

  const impact = useQuery(api.commerce.purchasing.supplierImpact, supplier ? { branchId, supplierId: supplier._id } : "skip");
  const [statusReason, setStatusReason] = useState("");
  const [requestDeactivation, setRequestDeactivation] = useState(false);
  const [confirmSimilar, setConfirmSimilar] = useState(false);
  const [terms, setTerms] = useState(() => ({
    address: supplier?.address ?? "", taxId: supplier?.taxId ?? "", paymentTerms: supplier?.paymentTerms ?? "",
    leadTimeDays: supplier?.leadTimeDays?.toString() ?? "", deliveryDays: supplier?.deliveryDays ?? "",
    minimumOrder: supplier?.minimumOrder ?? "",
  }));
  const [reviewedRevision, setReviewedRevision] = useState<number | undefined>(() => supplier?.revision);
  const [name, setName] = useState(supplier?.name ?? "");
  const [contactName, setContactName] = useState(supplier?.contactName ?? "");
  const [phone, setPhone] = useState(supplier?.phone ?? "");
  const [email, setEmail] = useState(supplier?.email ?? "");
  const [note, setNote] = useState(supplier?.note ?? "");
  const [status, setStatus] = useState<SupplierStatus>(supplier?.status ?? "active");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const posting = useKeptPost({
    prefix: "sup-save", saving, setSaving,
    entry: [name, contactName, phone, email, note, status, terms, statusReason, requestDeactivation, confirmSimilar, reviewedRevision],
  });

  const statusChanging = Boolean(supplier && status !== supplier.status);
  const isDirty =
    requestDeactivation || Boolean(statusReason) ||
    Object.entries(terms).some(([field, value]) => value !== String(supplier?.[field as keyof typeof terms] ?? "")) ||
    name !== (supplier?.name ?? "") ||
    contactName !== (supplier?.contactName ?? "") ||
    phone !== (supplier?.phone ?? "") ||
    email !== (supplier?.email ?? "") ||
    note !== (supplier?.note ?? "") ||
    status !== (supplier?.status ?? "active");
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);
  const isStale = Boolean(supplier && reviewedRevision !== undefined && supplier.revision !== reviewedRevision);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (posting.resend()) return;
    if (!name.trim()) {
      setError("Supplier name is required.");
      document.getElementById("sup-name")?.focus();
      return;
    }
    if (isStale) {
      setError("This supplier changed while open. Review the updated revision above before saving.");
      return;
    }
    if ((statusChanging || requestDeactivation) && (!impact || !statusReason.trim())) {
      setError("Review the open orders and enter a reason.");
      return;
    }
    const buyingTerms = {
      address: terms.address.trim() || undefined, taxId: terms.taxId.trim() || undefined,
      paymentTerms: terms.paymentTerms.trim() || undefined, deliveryDays: terms.deliveryDays.trim() || undefined,
      minimumOrder: terms.minimumOrder.trim() || undefined,
      leadTimeDays: terms.leadTimeDays === "" ? undefined : Number(terms.leadTimeDays),
    };
    const fields = {
      ...buyingTerms,
      name: name.trim(),
      contactName: contactName.trim() || undefined,
      phone: phone.trim() || undefined,
      email: email.trim() || undefined,
      note: note.trim() || undefined,
    };
    const change = supplier ? {
      branchId,
      supplierId: supplier._id,
      expectedRevision: reviewedRevision ?? supplier.revision,
      status,
      statusReason: statusReason.trim() || undefined,
      requestDeactivation,
      replaceTerms: true,
      ...fields,
    } : null;
    await posting.send({
      post: (operationKey) => change
        ? editSupplier({ ...change, operationKey })
        : addSupplier({ branchId, confirmSimilar, ...fields, operationKey }),
      done: () => onSaved(requestDeactivation),
      refused: (cause) => setError(parseStockError(cause, "Could not save supplier.").message),
    });
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      header={
        <>
          <SheetTitle>{supplier ? `Edit ${supplier.name}` : "Add supplier"}</SheetTitle>
          <SheetDescription>Supplier details are shared across branches. Organization owners manage supplier status.</SheetDescription>
        </>
      }
    >
      <div className="contents" data-enter-submits>
        <PurchasingForm
          onSubmit={handleSubmit}
          onCancel={requestClose}
          saving={saving}
          error={error}
          submitLabel={supplier ? "Save supplier" : "Add supplier"}
          footerSummary={posting.warning ? <PostWarning>{posting.warning}</PostWarning> : undefined}
        >
          {isStale && supplier && reviewedRevision !== undefined ? (
            <StockStaleBanner
              title="Supplier changed while editing"
              description={`This supplier moved from revision ${reviewedRevision} to ${supplier.revision}. Your typed edits are preserved — review the latest revision before saving.`}
              actionLabel="Review updated revision"
              onReview={() => {
                setReviewedRevision(supplier.revision);
                setError("");
              }}
            />
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="sup-name">Supplier name</Label>
            <Input id="sup-name" value={name} onChange={(event) => { setConfirmSimilar(false); setName(event.target.value); }} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="sup-contact">Contact name</Label>
              <Input id="sup-contact" value={contactName} onChange={(event) => setContactName(event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="sup-phone">Phone</Label>
              <Input id="sup-phone" type="tel" autoComplete="off" value={phone} onChange={(event) => { setConfirmSimilar(false); setPhone(event.target.value); }} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="sup-email">Email</Label>
            <Input id="sup-email" type="email" value={email} onChange={(event) => { setConfirmSimilar(false); setEmail(event.target.value); }} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="sup-note">Notes</Label>
            <Input id="sup-note" value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
          {([
            ["address", "Address"], ["taxId", "Tax ID"], ["paymentTerms", "Payment terms"],
            ["leadTimeDays", "Lead time (days)"], ["deliveryDays", "Delivery days"], ["minimumOrder", "Minimum order"],
          ] as const).map(([field, label]) => (
            <div className="grid gap-1.5" key={field}>
              <Label htmlFor={`sup-${field}`}>{label}</Label>
              <Input id={`sup-${field}`} value={terms[field]}
                {...(field === "leadTimeDays" ? { type: "number", min: 0, max: 3650, step: 1 } : {})}
                onChange={(event) => setTerms({ ...terms, [field]: event.target.value })} />
            </div>
          ))}
          {!supplier && <SimilarSuppliers branchId={branchId} name={name} phone={phone} email={email}
            confirmed={confirmSimilar} onConfirm={setConfirmSimilar} onUse={onUse} />}
          {supplier && impact?.organizationWide ? (
            <label className="flex items-center gap-2.5 text-sm">
              <input
                type="checkbox"
                checked={status === "active"}
                onChange={(event) => setStatus(event.target.checked ? "active" : "inactive")}
                className="size-4 accent-foreground"
              />
              <span>Active supplier (inactive suppliers cannot be used on new issued orders)</span>
            </label>
          ) : null}
          {supplier?.status === "active" && impact && !impact.organizationWide && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={requestDeactivation} onChange={(event) => setRequestDeactivation(event.target.checked)} />
              Request deactivation
            </label>
          )}
          {(statusChanging || requestDeactivation) && impact && (
            <div className="grid gap-2">
              <p className="text-sm">
                {`${impact.openOrders} open POs ${impact.organizationWide ? "across the organization" : "at this branch"}.`}
              </p>
              <Label htmlFor="sup-status-reason">Reason</Label>
              <Input id="sup-status-reason" required value={statusReason} onChange={(event) => setStatusReason(event.target.value)} />
            </div>
          )}
        </PurchasingForm>
      </div>
    </EditorSheet>
  );
}

function SupplierHistorySheet({
  branchId,
  supplier,
  onClose,
}: {
  branchId: Id<"branches">;
  supplier: SupplierRow;
  onClose: () => void;
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.purchasing.history,
    { branchId, entity: "supplier", entityId: supplier._id },
    { initialNumItems: 20 },
  );

  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle>{supplier.name} · History</SheetTitle>
          <SheetDescription>Changes recorded for this supplier.</SheetDescription>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          <SupplierActivityLinks supplierId={supplier._id} />
          <PurchaseEventHistory
            events={results}
            loading={status === "LoadingFirstPage"}
            hasMore={status === "CanLoadMore"}
            loadingMore={status === "LoadingMore"}
            onLoadMore={() => loadMore(20)}
          />
        </div>
        <div className="flex justify-end border-t border-border px-5 py-4 sm:px-6">
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </EditorSheet>
  );
}

function SupplierActivityLinks({ supplierId }: { supplierId: Id<"suppliers"> }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Link className="underline" href={supplierActivityHref("orders", supplierId)}>View orders</Link>
      <Link className="underline" href={supplierActivityHref("receipts", supplierId)}>View receipts</Link>
    </div>
  );
}

function SimilarSuppliers({ branchId, name, phone, email, activeOnly, confirmed, onConfirm, onUse }: {
  branchId: Id<"branches">; name: string; phone: string; email: string; activeOnly?: boolean;
  confirmed: boolean; onConfirm: (value: boolean) => void; onUse: (supplier: SupplierRow) => void;
}) {
  const debouncedName = useDebounced(name.trim(), 200);
  const debouncedPhone = useDebounced(phone.trim(), 200);
  const debouncedEmail = useDebounced(email.trim(), 200);
  const matches = useQuery(api.commerce.purchasing.supplierMatches,
    debouncedName.length >= 2 || debouncedPhone || debouncedEmail
      ? { branchId, name: debouncedName, phone: debouncedPhone, email: debouncedEmail } : "skip");
  if (!matches?.length) return null;
  return (
    <div className="grid gap-2 rounded-lg bg-muted/60 p-3 text-sm">
      <p className="font-medium">Similar suppliers</p>
      {matches.map((match) => (
        <div key={match._id} className="flex flex-wrap items-center justify-between gap-2">
          <span>{match.name} · {match.status}</span>
          {(!activeOnly || match.status === "active") && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onUse(match)}>Use this supplier</Button>
          )}
        </div>
      ))}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={confirmed} onChange={(event) => onConfirm(event.target.checked)} />
        Create a separate supplier
      </label>
    </div>
  );
}
