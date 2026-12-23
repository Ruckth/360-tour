import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { flushSync } from "react-dom";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import type { useConfirm } from "@/components/admin/ConfirmDialog";
import { staffDate } from "@/shared/format/dates";
import { createOperationKey, parseStockError, parseWholeQuantity } from "./stock-format";

export type TransferDetail = NonNullable<FunctionReturnType<typeof api.commerce.stockExpansion.transferDetail>>;
type TransferLine = TransferDetail["lines"][number];
type LineUnits = { lineId: Id<"stockTransferLines">; quantity: number };
type ReceiptLine = LineUnits & { allocations?: { lotId: Id<"stockLots">; quantity: number }[] };

/** Why units of a transfer never arrived. The transfer keeps these words as its reason; Losses doesn't read them. */
export const SHORTAGE_REASONS = { lost: "Lost in transit", damaged: "Damaged in transit", sentShort: "Sent short" } as const;
type Shortage = keyof typeof SHORTAGE_REASONS;
export const SHORTAGES = Object.keys(SHORTAGE_REASONS) as Shortage[];
export type MissingCause = "open" | Shortage;

/** A stored shortage reason in the reader's language when it is one of the quick ones; other words as written. */
export function useShortageReasonText() {
  const t = useTranslations("Commerce.stock.transfers");
  return (stored: string) => {
    const known = SHORTAGES.find((key) => SHORTAGE_REASONS[key] === stored);
    return known ? t(`shortage.${known}`) : stored;
  };
}

export function receiptFields(line: TransferLine): { id: string; lotId?: Id<"stockLots">; label: string; remaining: number }[] {
  return line.lots.length
    ? line.lots.map((lot) => ({ id: lot.lotId, lotId: lot.lotId, label: `${lot.code ?? lot.lotId}${lot.expiresAt ? ` · expires ${staffDate(lot.expiresAt)}` : ""}`, remaining: lot.quantity - lot.received }))
    : [{ id: line._id, lotId: undefined, label: "Receive now", remaining: line.quantity - line.received }];
}

/** What the boxes add up to. A box nobody touched counts everything still on the way. */
function readReceipt(detail: TransferDetail, inputs: Record<string, string>) {
  const lines: ReceiptLine[] = [];
  const missing: LineUnits[] = [];
  let received = 0;
  let missingUnits = 0;
  let invalidField: string | undefined;
  for (const line of detail.lines) {
    let quantity = 0;
    const allocations: NonNullable<ReceiptLine["allocations"]> = [];
    for (const field of receiptFields(line)) {
      const raw = inputs[field.id] ?? (field.remaining > 0 ? String(field.remaining) : "");
      if (field.remaining <= 0 && !raw.trim()) continue;
      const parsed = parseWholeQuantity(raw, { allowZero: true });
      if (!parsed.ok || parsed.value === undefined || parsed.value > field.remaining) invalidField ??= field.id;
      const units = parsed.ok ? parsed.value ?? 0 : 0;
      quantity += units;
      if (field.lotId && units) allocations.push({ lotId: field.lotId, quantity: units });
    }
    if (quantity) lines.push({ lineId: line._id, quantity, allocations: allocations.length ? allocations : undefined });
    const short = line.quantity - line.received - quantity;
    if (short > 0) missing.push({ lineId: line._id, quantity: short });
    received += quantity;
    missingUnits += Math.max(0, short);
  }
  return { lines, missing, received, missingUnits, invalidField };
}

/**
 * Receiving a transfer: every box starts at what is still on the way, so a full delivery is one button. When units are
 * missing, a lead says what happened to them and the receipt and the shortage post together; anyone else receives
 * what came and the rest stays open.
 */
export function useTransferReceipt({ branchId, detail, ask, onError, onPosted }: {
  branchId: Id<"branches">;
  detail: TransferDetail | null | undefined;
  ask: ReturnType<typeof useConfirm>;
  onError: (message: string) => void;
  onPosted: (message: string, done: boolean) => void;
}) {
  const t = useTranslations("Commerce.stock.transfers");
  const tPost = useTranslations("Commerce.stock.balances.adjust");
  const receiveTransfer = useMutation(api.commerce.stockExpansion.receiveTransfer);
  const receiveShort = useMutation(api.commerce.stockExpansion.receiveTransferShort);
  const closeShort = useMutation(api.commerce.stockExpansion.closeTransferShort);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [cause, setCause] = useState<MissingCause | "">("");
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The post whose answer never came: sent again as it was, with its key, so it can't post twice. */
  const [pending, setPending] = useState<{ payload: string; post: () => Promise<unknown>; message: string; done: boolean } | null>(null);
  /** An unanswered post that a changed entry replaced: it may still be in, whatever happens to the newer one. */
  const [older, setOlder] = useState(false);

  const receipt = detail ? readReceipt(detail, inputs) : null;
  const canReceive = detail?.permissions.receive === true;
  const canClose = detail?.permissions.closeShort === true;
  const open = detail?.transfer.state === "inTransit";
  const payload = receipt ? JSON.stringify([receipt.lines, cause]) : "";
  const retrying = pending !== null && pending.payload === payload;
  /** Posted, but the answer was lost: the sheet can only check it. */
  const verifying = canReceive && pending !== null && (detail?.transfer.state === "received" || detail?.transfer.state === "short");
  const missingUnits = open && canReceive ? receipt?.missingUnits ?? 0 : 0;
  const closes = missingUnits > 0 && canClose && cause !== "" && cause !== "open";
  const dirty = pending !== null || older || cause !== "" || (detail?.lines ?? []).flatMap(receiptFields)
    .some((field) => inputs[field.id] !== undefined && inputs[field.id] !== String(field.remaining));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!detail || !receipt || busy) return;
    onError("");
    let operation = retrying || verifying ? pending : null;
    if (!operation) {
      if (!open) return;
      const { lines, missing, received, invalidField } = receipt;
      if (invalidField) {
        flushSync(() => setShowErrors(true));
        document.getElementById(`tr-recv-${invalidField}`)?.focus();
        return;
      }
      if (missingUnits > 0 && canClose && !cause) {
        onError(t("pickCause"));
        document.querySelector<HTMLElement>('input[name="transfer-missing"]')?.focus();
        return;
      }
      if (!received && !closes) {
        onError("Enter at least one received quantity.");
        return;
      }
      const reason = closes ? SHORTAGE_REASONS[cause] : "";
      const route = t("route", { origin: detail.origin ?? "Origin", branch: detail.destination ?? "Destination" });
      const doubt = pending || older ? ` ${tPost("inDoubt")}` : "";
      const ok = await ask({
        title: closes ? t("confirmShort", { units: received, count: missingUnits }) : t("confirmReceive", { units: received }),
        description: (closes ? `${route} · ${t(`shortage.${cause}`)}. ${t("closesNote")}`
          : missingUnits ? `${route} · ${t("staysOpen", { count: missingUnits })}` : route + (doubt && ".")) + doubt,
        confirmLabel: closes ? t("receiveClose", { units: received, count: missingUnits }) : t("receiveSome", { units: received }),
        destructive: closes,
      });
      if (!ok) return;
      const transferId = detail.transfer._id;
      const requestId = createOperationKey("transfer-recv");
      operation = {
        payload,
        post: !closes ? () => receiveTransfer({ transferId, requestId, lines })
          : received ? () => receiveShort({ transferId, requestId, lines, short: missing, reason })
            : () => closeShort({ branchId, transferId, requestId, reviewed: missing, reason }),
        message: closes ? t("receivedShort", { units: received, count: missingUnits }) : t("received", { units: received }),
        done: closes || missingUnits === 0,
      };
      // The boxes keep what was sent: the live "still on the way" may move before the answer comes.
      setInputs(Object.fromEntries(detail.lines.flatMap(receiptFields)
        .flatMap((field) => { const raw = inputs[field.id] ?? (field.remaining > 0 ? String(field.remaining) : ""); return raw ? [[field.id, raw]] : []; })));
      if (pending) setOlder(true);
      setPending(operation);
    }
    setBusy(true);
    try {
      await operation.post();
      setPending(null);
      setOlder(false);
      setInputs({});
      setCause("");
      setShowErrors(false);
      onPosted(operation.message, operation.done);
    } catch (failure) {
      const { message, payload: refusal } = parseStockError(failure, "Could not receive transfer.");
      // A refusal posted nothing, so the next try is a new one. Anything else may have posted.
      if (refusal?.code) setPending(null);
      onError(message);
    } finally {
      setBusy(false);
    }
  }

  const submitLabel = verifying ? "Verify posted receipt"
    : !receipt || receipt.invalidField ? t("receive")
      : closes ? t("receiveClose", { units: receipt.received, count: missingUnits })
        : missingUnits === 0 ? t("receiveAll", { units: receipt.received })
          : canClose && !cause ? t("receiveSome", { units: receipt.received })
            : t("receiveLeave", { units: receipt.received, count: missingUnits });

  /** A post that got no answer may be in: says so until something tells, and before a changed entry posts on top of it. */
  const warning = busy || verifying || !(pending || older) ? null
    : tPost(older && pending ? "severalInDoubt" : retrying ? "unanswered" : "inDoubt");

  return {
    /** The page can receive now, or check a receipt whose answer was lost. */
    shown: canReceive && (open || verifying),
    submit, submitLabel, warning, busy, dirty, verifying, showErrors, missingUnits, canClose, cause, setCause,
    value: (id: string, remaining: number) => inputs[id] ?? (remaining > 0 && open ? String(remaining) : ""),
    setValue: (id: string, value: string) => setInputs((current) => ({ ...current, [id]: value })),
  };
}
