import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState, type FormEvent } from "react";
import { extraApprovalReason } from "convex/shared/commerce/orderLimit";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout, EditorSheet, FieldError, NumberField } from "@/components/admin/marketing/MarketingBits";
import { Button, ButtonLink } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import type { Href } from "@/platform/href";
import { formatMoney } from "@/shared/format";
import { HeldLotFields, useHeldLot } from "./held-lot";
import type { HeldGoodsRow } from "./HeldGoodsPanel";
import { LastPriceButton, type OrderSupplier } from "./last-purchase";
import { formatUnitCost, unitCostLabel, type PackLine } from "./purchase-pack";
import { usePurchasingWords } from "./purchasing-words";
import { PurchasingForm } from "./PurchasingForm";
import { createOperationKey, expiredLotRefusal, parseOptionalSatang, parseStockError, parseWholeQuantity } from "./stock-format";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { SupplierPickerField } from "./SupplierPicker";
import { SheetScanCheck } from "./scan/SheetScanCheck";

type Plan = FunctionReturnType<typeof api.commerce.purchasingShortcuts.heldExtraPlan>;
type OpenPlan = Extract<NonNullable<Plan>, { kind: "amend" | "new_order" }>;

type ExtraAccepted = { quantity: string; receiptReference: string } | { awaitingApproval: true; orderReference: string };

const isOpen = (plan: Plan | undefined): plan is OpenPlan => Boolean(plan && plan.kind !== "blocked");
/** Changes when another tap would do something else than the one the buyer read. */
const planKey = (plan: Plan | undefined) => isOpen(plan) ? `${plan.kind}:${plan.max}:${plan.kind === "amend" ? `${plan.orderId}:${plan.orderRevision}` : ""}` : plan === null ? "gone" : "blocked";

type SheetProps = {
  branchId: Id<"branches">;
  hold: HeldGoodsRow;
  orderHref: (orderId: Id<"purchaseOrders">) => Href;
  /** The longer way, for a buyer who doesn't receive: order now, a receiver accepts. */
  onCreateLinkedOrder: (hold: HeldGoodsRow) => void;
  onClose: () => void;
  onDone: (result: ExtraAccepted) => void;
};

/**
 * Accept held units nobody ordered: they are added to their order (or a linked one) and received on it in one server
 * step, so either both happen or nothing does. The sheet names the order, the units and the price first.
 */
export function HeldExtraSheet(props: SheetProps) {
  const { hold, orderHref, onCreateLinkedOrder, onClose } = props;
  const { t, quantity } = usePurchasingWords();
  const plan = useQuery(api.commerce.purchasingShortcuts.heldExtraPlan, { holdId: hold._id });
  // The plan the buyer reviews stays put: a change while the sheet is open is shown, never slipped in.
  const [reviewed, setReviewed] = useState<OpenPlan>();
  if (!reviewed && isOpen(plan)) setReviewed(plan);
  const lead = t("held.extraLead", { item: `${hold.item.productName} · ${hold.item.variantLabel}`, quantity: quantity([[hold.unresolved, hold]]) });
  const header = <><SheetTitle>{t("held.extraTitle")}</SheetTitle><SheetDescription>{lead}</SheetDescription></>;

  if (reviewed) return <ExtraForm {...props} key={planKey(reviewed)} header={header} plan={reviewed} changed={planKey(plan) !== planKey(reviewed)} onReview={() => setReviewed(undefined)} />;
  return (
    <EditorSheet open onClose={onClose} header={header}>
      <div className="px-5 py-5 sm:px-6">
        {plan === undefined ? <SkeletonRows label={t("held.loading")} rows={3} />
          : plan?.kind === "blocked" ? (
            <Callout tone="warning" action={plan.code === "RECEIVER_NEEDED" ? (
              <Button type="button" size="sm" onClick={() => onCreateLinkedOrder(hold)}>{t("held.createLinked")}</Button>
            ) : plan.orderId ? (
              <ButtonLink href={orderHref(plan.orderId)} size="sm" variant="outline">{t("held.openOrder", { reference: plan.orderReference ?? "" })}</ButtonLink>
            ) : undefined}>
              {plan.code === "RECEIVER_NEEDED" ? t("held.receiverNeeded") : plan.message}
            </Callout>
          ) : <Callout tone="info">{t("held.gone")}</Callout>}
      </div>
    </EditorSheet>
  );
}

function ExtraForm({ branchId, hold, onClose, onDone, header, plan, changed, onReview }: SheetProps & {
  header: React.ReactNode;
  plan: OpenPlan;
  changed: boolean;
  onReview: () => void;
}) {
  const { t, amount, quantity: quantityText } = usePurchasingWords();
  const accept = useMutation(api.commerce.purchasingShortcuts.acceptHeldExtraGoods);
  const [holdRevision] = useState(hold.revision);
  const [qtyText, setQtyText] = useState(String(plan.max));
  const [costText, setCostText] = useState("");
  const [tbc, setTbc] = useState(false);
  const [supplier, setSupplier] = useState<OrderSupplier | null>(plan.supplier);
  const lot = useHeldLot(branchId, hold.variantId, "hold-extra");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [qtyError, setQtyError] = useState("");
  const [costError, setCostError] = useState("");
  // The same request again after a lost answer never posts twice; any edit is a new request.
  const [opKey, setOpKey] = useState(() => createOperationKey("hold-extra"));
  const edited = () => {
    setOpKey(createOperationKey("hold-extra"));
    setError("");
  };
  const dirty = qtyText !== String(plan.max) || costText.trim() !== "" || tbc || lot.typed || supplier?.id !== plan.supplier?.id;
  const { requestClose } = useStockDirtyGuard(dirty, onClose, saving);
  const stale = !saving && (changed || hold.revision !== holdRevision);

  // An order that already has the item keeps its price; otherwise the buyer gives one, never filled in for them.
  const [orderLine, added] = "line" in plan ? [plan.line, undefined] : [undefined, plan];
  const priced: PackLine = { pack: (orderLine ?? added)?.pack, stockUnit: hold.item.stockUnit };
  const priceRequired = added?.kind === "amend" && added.priceRequired;
  const parsedQty = parseWholeQuantity(qtyText, { allowZero: false, max: plan.max });
  const units = parsedQty.ok ? parsedQty.value ?? 0 : 0;
  const cost = parseOptionalSatang(costText);
  const unitCost = orderLine ? orderLine.unitCost : cost.ok ? cost.value : undefined;
  const approval = units ? extraApprovalReason(plan.limit, { quantity: units, unitCost, pack: priced.pack }) : null;
  const limit = formatMoney(plan.limit?.limit ?? 0);
  // Nobody may take an order past the limit by amending it alone: that needs the other approver, so nothing is posted.
  const refused = plan.kind === "amend" && approval !== null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setQtyError("");
    setCostError("");
    if (!parsedQty.ok || !units) {
      setQtyError(parsedQty.ok ? "Enter how many units to accept." : parsedQty.error);
      document.getElementById("hold-extra-qty")?.focus();
      return;
    }
    if (!orderLine && (!cost.ok || (priceRequired && cost.value === undefined && !tbc))) {
      setCostError(cost.ok ? t("order.priceNeeded") : cost.error);
      document.getElementById("hold-extra-cost")?.focus();
      return;
    }
    if (!supplier) return setError(t("held.supplierNeeded"));
    const lotProblem = lot.problem();
    if (lotProblem) {
      setError(lotProblem.message);
      document.getElementById(lotProblem.focusId)?.focus();
      return;
    }
    if (stale) return setError(t("held.changed"));
    setSaving(true);
    try {
      const result = await accept({
        holdId: hold._id, expectedRevision: holdRevision, quantity: units, operationKey: opKey,
        way: plan.kind === "amend" ? { kind: "amend", orderRevision: plan.orderRevision } : { kind: "new_order", supplierId: supplier.id },
        ...(orderLine ? {} : {
          ...(priced.pack ? { pack: priced.pack } : {}),
          ...(unitCost !== undefined ? { unitCost } : tbc ? { priceTbc: true } : {}),
        }),
        ...lot.args,
      });
      onDone(result.awaitingApproval
        ? { awaitingApproval: true, orderReference: result.reference ?? "" }
        : { quantity: quantityText([[units, hold]]), receiptReference: result.reference ?? "" });
    } catch (cause) {
      setError(expiredLotRefusal(cause) ? lot.expired : parseStockError(cause, "Could not accept the held goods.").message);
      setSaving(false);
    }
  }

  const submitLabel = plan.kind === "new_order" && approval ? t("order.sendForApproval")
    : !units ? t("held.submitNone")
    : t(plan.kind === "amend" ? "held.addAndAccept" : "held.createAndAccept", { quantity: amount(units, hold) });
  return (
    <EditorSheet open onClose={requestClose} header={header}>
      <PurchasingForm filledIn onSubmit={(event) => void handleSubmit(event)} onCancel={requestClose} saving={saving} error={error} submitLabel={submitLabel} submitDisabled={refused}>
        <SheetScanCheck branchId={branchId} />
        {stale ? <StockStaleBanner title={t("held.changed")} description="" onReview={onReview} /> : null}
        <Callout tone="info">
          {plan.kind === "amend" ? t("held.amendNote", { reference: plan.orderReference, supplier: plan.supplier.name }) : t("held.orderNote")}
        </Callout>
        <div className="grid gap-1.5">
          <Label htmlFor="hold-extra-qty">{t("held.units", { max: amount(plan.max, hold) })}</Label>
          <NumberField id="hold-extra-qty" value={qtyText} aria-invalid={Boolean(qtyError)} aria-describedby={qtyError ? "hold-extra-qty-error" : undefined}
            onChange={(event) => { setQtyText(event.target.value); setQtyError(""); edited(); }} />
          <FieldError id="hold-extra-qty-error">{qtyError}</FieldError>
        </div>
        {plan.kind === "new_order" ? (
          <div className="grid gap-1.5">
            <Label>Supplier</Label>
            {plan.supplier ? <p className="text-sm text-foreground">{plan.supplier.name}</p> : (
              <SupplierPickerField branchId={branchId} value={supplier?.id ?? null} selectedName={supplier?.name} canCreate required
                onChange={(next) => { setSupplier(next); edited(); }} />
            )}
          </div>
        ) : null}
        {orderLine ? (
          <p className="text-sm text-muted-foreground">
            {orderLine.unitCost === undefined ? t("held.noOrderPrice") : t("held.orderPrice", { price: formatUnitCost(orderLine.unitCost, priced) })}
          </p>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor="hold-extra-cost">{unitCostLabel(priced)}</Label>
            <NumberField id="hold-extra-cost" value={costText} prefix="฿" inputMode="decimal" aria-invalid={Boolean(costError)} aria-describedby={costError ? "hold-extra-cost-error" : undefined}
              onChange={(event) => { setCostText(event.target.value); setCostError(""); edited(); }} />
            <FieldError id="hold-extra-cost-error">{costError}</FieldError>
            {added?.lastPrice ? (
              <LastPriceButton price={added.lastPrice} line={priced} costText={costText} supplierName={supplier?.name}
                onUse={(text) => { setCostText(text); setCostError(""); edited(); }} />
            ) : null}
            {costText.trim() ? null : (
              <label className="inline-flex items-center gap-2 text-sm pointer-coarse:min-h-11">
                <input type="checkbox" className="size-4 accent-foreground" checked={tbc} onChange={(event) => { setTbc(event.target.checked); setCostError(""); edited(); }} />
                {t("order.priceTbc")}
              </label>
            )}
          </div>
        )}
        <HeldLotFields lot={lot} onEdit={edited} />
        {approval ? (
          <Callout tone="warning" role="status">
            {plan.kind === "new_order" ? t("held.orderOverLimit", { limit }) : t(approval === "over_limit" ? "held.amendOverLimit" : "held.amendUnpriced", { limit })}
          </Callout>
        ) : null}
      </PurchasingForm>
    </EditorSheet>
  );
}
