import type { Href } from "@/platform/href";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { PackageCheck, ShieldAlert, Truck, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout, EditorSheet, FieldError, NumberField } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { staffDateTime } from "@/shared/format/dates";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { PHONE_LIST } from "./phone-list";
import { PurchasingForm } from "./PurchasingForm";
import { HeldLotFields, useHeldLot } from "./held-lot";
import { usePurchasingWords } from "./purchasing-words";
import { createOperationKey, expiredLotRefusal, holdAge, parseStockError, parseWholeQuantity, STOCK_PAGE_SIZE } from "./stock-format";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { DeclineHoldSheet, HeldExtraSheet, nearby, OrderEditorSheet, whenOpened } from "./lazy-sheets";
import { SheetScanCheck } from "./scan/SheetScanCheck";
import { useKeptPaginatedQuery } from "@/shared/convex/kept-queries";
import { cn } from "@/lib/utils";

export type HeldGoodsRow = FunctionReturnType<typeof api.commerce.purchasing.holds>["page"][number];
type HoldStatus = HeldGoodsRow["status"];

/**
 * Held goods queue: unresolved units, supplier and age per hold, an exact receipt-reference or item filter (server-side,
 * within the branch and status) and the acceptance paths each hold actually has.
 */
export function HeldGoodsPanel({
  branch,
  access,
  status,
  onStatusChange,
  detailHref,
  onCreateLinkedOrder,
  onNotice,
}: {
  branch: { id: Id<"branches">; name: string };
  access: { buyer: boolean; receiver: boolean; directOrder: boolean; policy: { separateReceiving: boolean } };
  status: HoldStatus;
  onStatusChange: (status: HoldStatus) => void;
  detailHref: (path: `${"orders" | "receipts"}/${string}`) => Href;
  onCreateLinkedOrder: (hold: HeldGoodsRow) => void;
  onNotice: (message: string) => void;
}) {
  const t = useTranslations("Commerce.stock.purchasing");
  const [referenceText, setReferenceText] = useState("");
  const [receiptReference, setReceiptReference] = useState("");
  const [item, setItem] = useState<{ variantId: Id<"productVariants">; label: string } | null>(null);
  const [declining, setDeclining] = useState<HeldGoodsRow | null>(null);
  const [accepting, setAccepting] = useState<HeldGoodsRow | null>(null);
  const [acceptingExtra, setAcceptingExtra] = useState<HeldGoodsRow | null>(null);
  const [recordingPickup, setRecordingPickup] = useState<HeldGoodsRow | null>(null);
  const [now] = useState(() => Date.now());

  const { results, status: queryStatus, loadMore } = useKeptPaginatedQuery(
    api.commerce.purchasing.holds,
    {
      branchId: branch.id, status,
      ...(receiptReference ? { receiptReference } : item ? { variantId: item.variantId } : {}),
    },
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const current = (row: HeldGoodsRow | null) => (row ? results.find((r) => r._id === row._id) ?? row : null);
  const filtered = Boolean(receiptReference || item);
  const holdsByReceipt = new Map<Id<"supplierReceipts">, HeldGoodsRow[]>();
  for (const hold of results) {
    const group = holdsByReceipt.get(hold.receiptId);
    if (group) group.push(hold);
    else holdsByReceipt.set(hold.receiptId, [hold]);
  }

  function applyReference(event: FormEvent) {
    event.preventDefault();
    setItem(null);
    setReceiptReference(referenceText.trim());
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Extra or wrong goods. Not in stock until you accept them.
        </p>
        <Select value={status} onValueChange={(value) => onStatusChange(value as HoldStatus)}>
          <SelectTrigger aria-label="Held goods status" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Unresolved holds</SelectItem>
            <SelectItem value="accepted">Accepted</SelectItem>
            <SelectItem value="declined">Declined</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <form onSubmit={applyReference} className="flex flex-wrap items-end gap-2" role="search" aria-label="Find held goods">
        <div className="grid gap-1.5">
          <Label htmlFor="hold-receipt-ref">Receipt reference</Label>
          <Input
            id="hold-receipt-ref"
            type="search"
            value={referenceText}
            maxLength={64}
            placeholder="e.g. GR-261128-7KQ4M"
            className="w-64 max-w-full font-mono"
            onChange={(event) => setReferenceText(event.target.value)}
          />
        </div>
        <Button type="submit" variant="secondary">Find</Button>
        {filtered ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setReferenceText("");
              setReceiptReference("");
              setItem(null);
            }}
          >
            <X aria-hidden className="size-4" />
            Clear {receiptReference ? `receipt ${receiptReference}` : item?.label}
          </Button>
        ) : null}
      </form>

      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {queryStatus === "LoadingFirstPage" ? (
          <SkeletonRows label="Loading held goods" rows={4} />
        ) : results.length === 0 ? (
          <EmptyState compact>
            {filtered
              ? `No ${status === "open" ? "unresolved" : status} holds match ${receiptReference || item?.label} at ${branch.name}.`
              : status === "open"
                ? `No unresolved held goods at ${branch.name}.`
                : `No ${status} holds found.`}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {[...holdsByReceipt.values()].map((holds) => (
              <li key={holds[0].receiptId}>
                <div className="flex flex-wrap items-center gap-x-2 bg-muted/40 px-4 text-xs text-muted-foreground">
                  <Link href={detailHref(`receipts/${holds[0].receiptId}`)} className="flex min-h-11 items-center font-mono font-medium text-foreground underline underline-offset-4 sm:min-h-9">
                    {holds[0].receiptReference}
                  </Link>
                  {holds[0].supplierName}
                </div>
                <ul className="divide-y divide-border">
                  {holds.map((hold) => {
                    const age = holdAge(hold.createdAt, now);
                    const path = hold.acceptPath;
                    return (
                      <li key={hold._id} className="flex flex-wrap items-start justify-between gap-4 p-4">
                        <div className="grid min-w-0 flex-1 gap-1 max-sm:basis-full">
                          <div className="flex flex-wrap items-center gap-2">
                            {/* The list is one status at a time, and the filter names it. */}
                            {hold.status === "open" ? <StatusBadge tone={age.tone} label={age.label} /> : null}
                            <button
                              type="button"
                              className="text-left font-medium text-foreground hover:underline"
                              title="Show only this item"
                              onClick={() => {
                                setReferenceText("");
                                setReceiptReference("");
                                setItem({ variantId: hold.variantId, label: `${hold.item.productName} · ${hold.item.variantLabel}` });
                              }}
                            >
                              {hold.item.productName} · {hold.item.variantLabel}
                            </button>
                          </div>
                          <p className="text-sm tabular-nums text-foreground">
                            {hold.status === "open" ? (
                              <>
                                <strong>{hold.unresolved} unresolved</strong>
                                <span className="text-muted-foreground"> of {hold.quantity} held{hold.acceptedQuantity ? ` · ${hold.acceptedQuantity} accepted` : ""}</span>
                              </>
                            ) : (
                              <span className="text-muted-foreground">{hold.quantity} held · {hold.acceptedQuantity} accepted</span>
                            )}
                          </p>
                          <p className="text-sm text-foreground">{hold.reason}</p>
                          <p className="text-xs text-muted-foreground">
                            {hold.orderId ? (
                              <>
                                {"Order "}
                                <Link href={detailHref(`orders/${hold.orderId}`)} className="font-mono underline underline-offset-4">
                                  {hold.orderReference ?? hold.orderId}
                                </Link>
                                {" · "}
                              </>
                            ) : null}
                            {staffDateTime(hold.createdAt)}
                          </p>
                          {hold.resolution ? (
                            <p className="text-xs text-muted-foreground">
                              Resolution: {hold.resolution}
                              {hold.resolvedByLabel ? ` (${hold.resolvedByLabel})` : ""}
                            </p>
                          ) : null}
                          {hold.handoff ? (
                            <p className="text-xs text-muted-foreground">
                              Handoff:{" "}
                              {[
                                hold.handoff.carrier,
                                hold.handoff.returnReference ? `Return ref ${hold.handoff.returnReference}` : undefined,
                                hold.handoff.note,
                                hold.handoff.collectedAt ? `Collected ${staffDateTime(hold.handoff.collectedAt)}` : "Awaiting pickup",
                              ].filter(Boolean).join(" · ")}
                            </p>
                          ) : null}
                          {path?.kind === "order_closed" ? (
                            <p className="text-xs text-muted-foreground">
                              {path.orderReference} is closed, so these goods can only go on a linked order or back to the supplier.
                            </p>
                          ) : null}
                        </div>
                        {hold.status === "open" && access.buyer ? (
                          <HoldActions
                            hold={hold}
                            access={access}
                            orderHref={(orderId) => detailHref(`orders/${orderId}`)}
                            onAccept={() => setAccepting(hold)}
                            onAcceptExtra={() => setAcceptingExtra(hold)}
                            onCreateLinkedOrder={() => onCreateLinkedOrder(hold)}
                            onDecline={() => setDeclining(hold)}
                          />
                        ) : null}
                        {hold.status === "declined" && access.buyer && !hold.handoff?.collectedAt ? (
                          <Button type="button" size="sm" variant="ghost" onClick={() => setRecordingPickup(hold)}>
                            <Truck aria-hidden className="size-3.5" />
                            Record pickup
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {queryStatus === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" onClick={() => loadMore(STOCK_PAGE_SIZE)}>
            Load more holds
          </Button>
        </div>
      ) : null}

      {declining ? (
        <DeclineHoldSheet
          hold={current(declining)!}
          onClose={() => setDeclining(null)}
          onDone={() => {
            setDeclining(null);
            onNotice("Held goods declined.");
          }}
        />
      ) : null}
      {accepting ? (
        <AcceptHoldSheet
          branchId={branch.id}
          hold={current(accepting)!}
          onClose={() => setAccepting(null)}
          onDone={(quantity, reference) => {
            setAccepting(null);
            onNotice(t("held.done", { quantity, reference }));
          }}
        />
      ) : null}
      {acceptingExtra ? (
        <HeldExtraSheet
          branchId={branch.id}
          hold={current(acceptingExtra)!}
          orderHref={(orderId) => detailHref(`orders/${orderId}`)}
          onCreateLinkedOrder={(hold) => {
            setAcceptingExtra(null);
            onCreateLinkedOrder(hold);
          }}
          onClose={() => setAcceptingExtra(null)}
          onDone={(result) => {
            setAcceptingExtra(null);
            onNotice("awaitingApproval" in result
              ? t("held.sentForApproval", { reference: result.orderReference })
              : t("held.done", { quantity: result.quantity, reference: result.receiptReference }));
          }}
        />
      ) : null}
      {recordingPickup ? (
        <HoldPickupSheet
          hold={current(recordingPickup)!}
          onClose={() => setRecordingPickup(null)}
          onDone={() => {
            setRecordingPickup(null);
            onNotice("Pickup recorded.");
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * What a buyer can do with open held goods: accept what the order still needs, or accept units beyond it. The longer
 * ways stay in the menu, and in view where one step won't do: a branch that separates ordering from receiving, or units
 * that need a new order while the buyer doesn't receive. Goods with a linked order already are left to it: the row opens
 * that order and offers no other way to accept them.
 */
function HoldActions({ hold, access, orderHref, onAccept, onAcceptExtra, onCreateLinkedOrder, onDecline }: {
  hold: HeldGoodsRow;
  access: { receiver: boolean; directOrder: boolean; policy: { separateReceiving: boolean } };
  orderHref: (orderId: Id<"purchaseOrders">) => Href;
  onAccept: () => void;
  onAcceptExtra: () => void;
  onCreateLinkedOrder: () => void;
  onDecline: () => void;
}) {
  const t = useTranslations("Commerce.stock.purchasing");
  const router = useRouter();
  const path = hold.acceptPath;
  const item = `${hold.item.productName} · ${hold.item.variantLabel}`;
  const { separateReceiving } = access.policy;
  const raised = path && path.kind !== "own_order" && path.replacement
    ? { label: t("held.openOrder", { reference: path.replacement.orderReference }), href: orderHref(path.replacement.orderId) }
    : null;
  // Raising their own order beside a linked one would take the same units twice.
  const amend = path?.kind === "no_due" && !raised ? { label: `Amend ${path.orderReference} to accept`, href: orderHref(path.orderId) } : null;
  const canLink = access.directOrder && path?.kind !== "own_order" && !raised;
  const needsNewOrder = path?.kind === "no_order" || path?.kind === "order_closed";
  const longWay = separateReceiving || (needsNewOrder && !access.receiver);
  return (
    <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
      {path?.kind === "own_order" ? (
        path.selfReceiptBlocked ? <p className="text-xs text-muted-foreground sm:max-w-40">{t("receive.selfReceipt")}</p> : (
          <Button type="button" size="sm" variant="secondary" aria-label={t("held.acceptFor", { item })} onClick={onAccept}>
            <PackageCheck aria-hidden className="size-3.5 max-sm:hidden" />
            {t("held.accept")}
          </Button>
        )
      ) : longWay ? (
        <>
          {amend ? <ButtonLink href={amend.href} size="sm" variant="ghost">{amend.label}</ButtonLink> : null}
          {raised ? <ButtonLink href={raised.href} size="sm" variant="ghost">{raised.label}</ButtonLink> : null}
          {canLink ? <Button type="button" size="sm" variant="ghost" {...nearby(OrderEditorSheet)} onClick={onCreateLinkedOrder}>{t("held.createLinked")}</Button> : null}
        </>
      ) : raised ? (
        <ButtonLink href={raised.href} size="sm" variant="ghost">{raised.label}</ButtonLink>
      ) : amend || canLink ? (
        <Button type="button" size="sm" variant="secondary" aria-label={t("held.extraFor", { item })} {...nearby(HeldExtraSheet)} onClick={onAcceptExtra}>
          <PackageCheck aria-hidden className="size-3.5 max-sm:hidden" />
          {t("held.extra")}
        </Button>
      ) : null}
      <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" {...nearby(DeclineHoldSheet)} onClick={onDecline}>
        <ShieldAlert aria-hidden className="size-3.5 max-sm:hidden" />
        Decline & return
      </Button>
      <MoreMenu
        label={t("held.more", { item })}
        onOpen={whenOpened(!longWay && canLink && OrderEditorSheet)}
        items={[
          { label: amend?.label ?? "", hidden: longWay || !amend, onSelect: () => { if (amend) router.push(amend.href); } },
          { label: t("held.createLinked"), hidden: longWay || !canLink, onSelect: onCreateLinkedOrder },
        ]}
      />
    </div>
  );
}

function AcceptHoldSheet({
  branchId,
  hold,
  onClose,
  onDone,
}: {
  branchId: Id<"branches">;
  hold: HeldGoodsRow;
  onClose: () => void;
  /** What went into stock ("6 units") and the receipt it is on. */
  onDone: (quantity: string, receiptReference: string) => void;
}) {
  const { t, quantity } = usePurchasingWords();
  const accept = useMutation(api.commerce.purchasing.acceptHeldGoods);
  const lot = useHeldLot(branchId, hold.variantId, "hold-acc");
  const path = hold.acceptPath?.kind === "own_order" ? hold.acceptPath : null;
  const max = path ? Math.min(hold.unresolved, path.due) : 0;
  const [initialQty] = useState(String(max));
  const [reviewedRevision, setReviewedRevision] = useState(hold.revision);
  const [qtyText, setQtyText] = useState(initialQty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [opKey, setOpKey] = useState(() => createOperationKey("hold-acc"));
  const { requestClose } = useStockDirtyGuard(qtyText !== initialQty || lot.typed, onClose, saving);
  const isStale = hold.revision !== reviewedRevision;
  const parsed = parseWholeQuantity(qtyText, { allowZero: false, max });
  const units = parsed.ok ? parsed.value ?? 0 : 0;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!path) {
      setError("This hold can no longer be accepted on its order.");
      return;
    }
    if (!parsed.ok || !units) {
      setError(parsed.ok ? "Enter how many units to accept." : parsed.error);
      document.getElementById("hold-acc-qty")?.focus();
      return;
    }
    const lotProblem = lot.problem();
    if (lotProblem) {
      setError(lotProblem.message);
      document.getElementById(lotProblem.focusId)?.focus();
      return;
    }
    if (isStale) {
      setError("This held goods record changed while open. Review the updated hold above before accepting.");
      return;
    }
    setSaving(true);
    try {
      const result = await accept({
        holdId: hold._id,
        expectedRevision: reviewedRevision,
        quantity: units,
        ...lot.args,
        operationKey: opKey,
      });
      onDone(quantity([[units, hold]]), result.reference ?? path.orderReference);
    } catch (cause) {
      setError(expiredLotRefusal(cause) ? lot.expired : parseStockError(cause, "Could not accept the held goods.").message);
      setOpKey(createOperationKey("hold-acc"));
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      header={
        <>
          <SheetTitle>{t("held.acceptTitle")}</SheetTitle>
          <SheetDescription>
            {hold.item.productName} · {hold.item.variantLabel}: {hold.unresolved} unresolved
            {path ? ` · ${path.due} still due on ${path.orderReference}` : ""}
          </SheetDescription>
        </>
      }
    >
      <PurchasingForm filledIn onSubmit={(event) => void handleSubmit(event)} onCancel={requestClose} saving={saving} error={error}
        submitLabel={units ? t("held.submit", { quantity: quantity([[units, hold]]) }) : t("held.submitNone")}>
        <SheetScanCheck branchId={branchId} />
        {isStale && !saving ? (
          <StockStaleBanner
            title="Held goods record changed"
            description="This hold was updated elsewhere. Review the latest quantity before accepting."
            actionLabel="Review updated hold"
            onReview={() => {
              setReviewedRevision(hold.revision);
              setError("");
              setOpKey(createOperationKey("hold-acc"));
            }}
          />
        ) : null}
        <Callout tone="info">
          Posts a receipt on {path?.orderReference ?? "the order"} from these held goods. On hand rises, the order&apos;s due units fall and the hold closes once all units are accepted.
        </Callout>
        <div className="grid gap-1.5">
          <Label htmlFor="hold-acc-qty">Units to accept (max {max})</Label>
          <NumberField id="hold-acc-qty" value={qtyText} onChange={(event) => { setQtyText(event.target.value); setOpKey(createOperationKey("hold-acc")); }} />
        </div>
        <HeldLotFields lot={lot} onEdit={() => setOpKey(createOperationKey("hold-acc"))} />
      </PurchasingForm>
    </EditorSheet>
  );
}

function HoldPickupSheet({ hold, onClose, onDone }: { hold: HeldGoodsRow; onClose: () => void; onDone: () => void }) {
  const record = useMutation(api.commerce.purchasing.recordHeldGoodsHandoff);
  const [carrier, setCarrier] = useState(hold.handoff?.carrier ?? "");
  const [returnReference, setReturnReference] = useState(hold.handoff?.returnReference ?? "");
  const [note, setNote] = useState(hold.handoff?.note ?? "");
  const [collected, setCollected] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [opKey, setOpKey] = useState(() => createOperationKey("hold-pickup"));
  const dirty = carrier !== (hold.handoff?.carrier ?? "") || returnReference !== (hold.handoff?.returnReference ?? "") || note !== (hold.handoff?.note ?? "");
  const { requestClose } = useStockDirtyGuard(dirty, onClose, saving);
  const fresh = () => setOpKey(createOperationKey("hold-pickup"));

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setFieldError("");
    if (!dirty && !collected) {
      setFieldError("Enter a detail or confirm the pickup.");
      document.getElementById("hold-pickup-carrier")?.focus();
      return;
    }
    setSaving(true);
    try {
      await record({
        holdId: hold._id,
        expectedRevision: hold.revision,
        handoff: {
          carrier: carrier.trim() || undefined,
          returnReference: returnReference.trim() || undefined,
          note: note.trim() || undefined,
          collected: collected || undefined,
        },
        operationKey: opKey,
      });
      onDone();
    } catch (cause) {
      setError(parseStockError(cause, "Could not record the pickup.").message);
      fresh();
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      header={
        <>
          <SheetTitle>Record pickup</SheetTitle>
          <SheetDescription>
            {hold.item.productName} · {hold.item.variantLabel}: {hold.quantity} declined on {hold.receiptReference}
          </SheetDescription>
        </>
      }
    >
      <PurchasingForm opensReady onSubmit={handleSubmit} onCancel={requestClose} saving={saving} error={error} submitLabel="Save handoff">
        <div className="grid gap-1.5">
          <Label htmlFor="hold-pickup-carrier">Carrier or driver</Label>
          <Input id="hold-pickup-carrier" value={carrier} maxLength={200} aria-describedby={fieldError ? "hold-pickup-err" : undefined}
            onChange={(event) => { setCarrier(event.target.value); fresh(); }} />
          <FieldError id="hold-pickup-err">{fieldError}</FieldError>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="hold-pickup-ref">Supplier return reference</Label>
          <Input id="hold-pickup-ref" value={returnReference} maxLength={64} onChange={(event) => { setReturnReference(event.target.value); fresh(); }} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="hold-pickup-note">Collection note</Label>
          <Input id="hold-pickup-note" value={note} maxLength={2000} onChange={(event) => { setNote(event.target.value); fresh(); }} />
        </div>
        <label className="flex items-start gap-2 text-sm text-foreground">
          <input type="checkbox" checked={collected} onChange={(event) => { setCollected(event.target.checked); fresh(); }} className="mt-0.5 size-4 accent-foreground" />
          <span>The goods were collected now</span>
        </label>
      </PurchasingForm>
    </EditorSheet>
  );
}
