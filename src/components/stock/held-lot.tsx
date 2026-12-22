import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resortMidnight } from "convex/shared/time";
import { LotExpiryNotice } from "./ReceiveDeliverySections";
import { lotExpiryCheck } from "./stock-format";

/** The lot of held units being accepted: code and expiry are always typed, and required for a lot-tracked item. */
export function useHeldLot(branchId: Id<"branches">, variantId: Id<"productVariants">, idPrefix: string) {
  const expired = useTranslations("Commerce.stock.lots.receiving")("alreadyExpired");
  const tracked = useQuery(api.commerce.stockExpansion.trackedItems, { branchId, variantIds: [variantId] })?.includes(variantId) ?? false;
  const [code, setCode] = useState("");
  const [expiry, setExpiry] = useState("");
  const codeId = `${idPrefix}-lot`, expiryId = `${idPrefix}-lot-exp`;
  /** What stops this lot from being posted, and the field to fix. */
  function problem() {
    if (!tracked) return null;
    if (!code.trim() || !expiry) return { message: "Enter the lot code and expiry for this lot-tracked item.", focusId: code.trim() ? expiryId : codeId };
    return lotExpiryCheck(expiry)?.kind === "expired" ? { message: expired, focusId: expiryId } : null;
  }
  return { tracked, code, setCode, expiry, setExpiry, codeId, expiryId, problem, expired, typed: code.trim() !== "" || expiry !== "",
    args: tracked ? { lotReceipt: { code: code.trim(), expiresAt: expiry ? resortMidnight(expiry) : 0 } } : {} };
}

export function HeldLotFields({ lot, onEdit }: { lot: ReturnType<typeof useHeldLot>; onEdit: () => void }) {
  if (!lot.tracked) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="grid gap-1.5">
        <Label htmlFor={lot.codeId}>Lot code (required)</Label>
        <Input id={lot.codeId} value={lot.code} maxLength={80} onChange={(event) => { lot.setCode(event.target.value); onEdit(); }} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={lot.expiryId}>Lot expiry (required)</Label>
        <DatePicker yearSelect id={lot.expiryId} value={lot.expiry} onValueChange={(value) => { lot.setExpiry(value); onEdit(); }} placeholder="Select expiry date" />
        <LotExpiryNotice date={lot.expiry} />
      </div>
    </div>
  );
}
