import { useMutation } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { ChoiceGroup, EditorSheet, FieldError, NumberField, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { createOperationKey, parseStockError, parseWholeQuantity } from "./stock-format";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { useOpeningGuard } from "./use-opening-guard";
import { SheetScanCheck } from "./scan/SheetScanCheck";

type WriteOffArgs = FunctionArgs<typeof api.commerce.stockLots.writeOffLotUnits>;
type Reason = WriteOffArgs["reasonCode"];
export type WrittenOffLot = FunctionReturnType<typeof api.commerce.stockLots.writeOffLotUnits> & { units: number; code: string };
/** The lot as the table shows it. `available` is 0 for an expired lot, so free units come from the other three. */
export type LotToWriteOff = { lotId: Id<"stockLots">; onHand: number; reserved: number; assigned: number; revision: number };

const REASONS: readonly Reason[] = ["damaged", "expired", "lost", "other"];
export const freeLotUnits = (lot: LotToWriteOff) => Math.max(0, lot.onHand - lot.reserved - (lot.assigned || 0));

/** Takes units of one lot out of stock: how many, why, one button. The reason is never picked for them. */
export function LotWriteOffSheet({ branchId, lot, live, code, itemName, onClose, onPosted }: {
  branchId: Id<"branches">;
  /** The lot when the sheet opened, and as it is now (undefined once it left the list). */
  lot: LotToWriteOff;
  live: LotToWriteOff | undefined;
  code: string;
  itemName: string;
  onClose: () => void;
  onPosted: (posted: WrittenOffLot) => void;
}) {
  const t = useTranslations("Commerce.stock.lots");
  const reasons = useTranslations("Commerce.stock.losses.reasons");
  const writeOff = useMutation(api.commerce.stockLots.writeOffLotUnits);
  const [reviewed, setReviewed] = useState(lot);
  const [quantity, setQuantity] = useState("1");
  const [reason, setReason] = useState<Reason | "">("");
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  /** The write-off whose answer never came: the same details go out again with its key and revision. */
  const [pending, setPending] = useState<WriteOffArgs | null>(null);
  const key = useRef("");
  const { requestClose } = useStockDirtyGuard(quantity !== "1" || reason !== "" || text !== "", onClose, saving);
  const justOpened = useOpeningGuard(true);

  const free = freeLotUnits(reviewed);
  const parsed = parseWholeQuantity(quantity, { allowZero: false, max: free });
  const units = parsed.ok ? parsed.value : undefined;
  const words = text.trim();
  const reasonMissing = !reason || (reason === "other" && !words);
  const sameAsPending = pending !== null && pending.quantity === units && pending.reasonCode === reason && (pending.reason ?? "") === (reason === "other" ? words : "");
  const stale = !sameAsPending && live !== undefined && (live.revision !== reviewed.revision || freeLotUnits(live) !== free);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // The second tap of a double tap on the row's button.
    if (justOpened()) return;
    setSubmitted(true);
    if (!units || reasonMissing || stale || !reason) return;
    if (!sameAsPending) key.current = createOperationKey("lot-write-off");
    const args: WriteOffArgs = sameAsPending ? pending : {
      branchId, lotId: reviewed.lotId, operationKey: key.current, expectedRevision: reviewed.revision, quantity: units, reasonCode: reason,
      ...(reason === "other" ? { reason: words } : {}),
    };
    setPending(args);
    setSaving(true);
    setError("");
    try {
      const posted = await writeOff(args);
      onPosted({ ...posted, units, code });
    } catch (cause) {
      const { message, payload } = parseStockError(cause, t("off.failed"));
      // A refusal posted nothing, so the next try is a new one. Anything else may have posted.
      if (payload?.code) setPending(null);
      setError(message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet open onClose={requestClose} header={
      <>
        <SheetTitle>{t("off.title", { code })}</SheetTitle>
        <SheetDescription>{itemName} · {t("off.free", { count: free })}</SheetDescription>
      </>
    }>
      <SheetForm compact onSubmit={(event) => void submit(event)} onCancel={requestClose} saving={saving} savingLabel={t("saving")}
        error={error || (submitted && reasonMissing ? t(reason === "other" ? "errors.reasonRequired" : "off.pickReason") : "")}
        submitDisabled={stale} submitLabel={units ? t("off.submit", { units }) : t("off.action")}>
        <SheetScanCheck branchId={branchId} />
        {stale ? (
          <StockStaleBanner title={t("off.changed")} description={t("off.free", { count: freeLotUnits(live) })} actionLabel={t("reload")}
            onReview={() => { setReviewed(live); setError(""); }} />
        ) : null}
        <div className="grid gap-1.5">
          <Label htmlFor="lot-off-qty">{t("off.quantity")}</Label>
          <NumberField id="lot-off-qty" value={quantity} aria-invalid={submitted && !units ? true : undefined}
            aria-describedby={submitted && !units ? "lot-off-qty-error" : undefined} onChange={(event) => setQuantity(event.target.value)} />
          {submitted && !units ? <FieldError id="lot-off-qty-error">{t("off.range", { max: free })}</FieldError> : null}
          {reviewed.onHand > free ? <p className="text-xs text-muted-foreground">{t("off.heldStay")}</p> : null}
        </div>
        <ChoiceGroup<Reason | ""> name="lot-off-reason" label={t("why")} value={reason} onChange={setReason} columns="grid-cols-2"
          options={REASONS.map((value) => ({ value, label: reasons(value) }))} />
        {reason === "other" ? (
          <div className="grid gap-1.5">
            <Label htmlFor="lot-off-text">{t("whatHappened")}</Label>
            <Input id="lot-off-text" value={text} maxLength={500} onChange={(event) => setText(event.target.value)} />
          </div>
        ) : null}
      </SheetForm>
    </EditorSheet>
  );
}
