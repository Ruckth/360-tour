import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { FieldError, NumberField } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { parseStockError, parseWholeQuantity } from "./stock-format";
import type { ResolvedBalanceRow } from "./StockFormGuard";

export function RequestReorderPoint({
  branchId,
  row,
  disabled,
  onSaved,
}: {
  branchId: Id<"branches">;
  row: ResolvedBalanceRow;
  disabled?: boolean;
  onSaved: (point: number | undefined) => void;
}) {
  const save = useMutation(api.commerce.stock.setReorderPoint);
  const [draft, setDraft] = useState<{ text: string; revision: number }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fieldId = `reorder-point-${row.variantId}`;
  const revision = row.reorderPointRevision ?? 0;
  const stale = draft !== undefined && draft.revision !== revision;

  function reviewLatest() {
    setDraft({ text: row.reorderPoint?.toString() ?? "", revision });
    setError("");
  }

  async function savePoint() {
    if (!draft || stale || busy || disabled) return;
    const parsed = parseWholeQuantity(draft.text, { allowBlank: true, allowZero: true, label: "Reorder point" });
    if (!parsed.ok) {
      setError(parsed.error);
      document.getElementById(fieldId)?.focus();
      return;
    }
    setError("");
    setBusy(true);
    try {
      await save({ branchId, variantId: row.variantId, quantity: parsed.value ?? null, expectedRevision: draft.revision });
      onSaved(parsed.value);
      setDraft(undefined);
    } catch (cause) {
      setError(parseStockError(cause, "Could not save the reorder point.").message);
    } finally {
      setBusy(false);
    }
  }

  if (!draft) return (
    <Button type="button" variant="ghost" size="sm" className="w-fit" disabled={disabled} onClick={reviewLatest}
      aria-label={`Edit reorder point for ${row.productName} · ${row.label}`}>
      {row.reorderPoint === undefined ? "Set reorder point" : `Reorder point ${row.reorderPoint} · Edit`}
    </Button>
  );

  return (
    <div className="grid gap-2 rounded-md border p-2.5">
      <Label htmlFor={fieldId}>Branch reorder point</Label>
      <NumberField id={fieldId} value={draft.text} disabled={busy || disabled} placeholder="Unset"
        aria-describedby={`${fieldId}-hint ${fieldId}-error`}
        aria-invalid={Boolean(error)}
        onChange={(event) => { setDraft({ ...draft, text: event.target.value }); setError(""); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          void savePoint();
        }} />
      <p id={`${fieldId}-hint`} className="text-xs text-muted-foreground">Save an empty field to clear it. This setting applies to new request lines at this branch.</p>
      <FieldError id={`${fieldId}-error`}>{error}</FieldError>
      {stale ? <p role="status" className="text-xs text-muted-foreground">The reorder point changed while you were editing.</p> : null}
      <div className="flex flex-wrap gap-2">
        {stale ? (
          <Button type="button" size="sm" disabled={busy || disabled} onClick={reviewLatest}>Review latest point</Button>
        ) : (
          <Button type="button" size="sm" disabled={busy || disabled} onClick={() => void savePoint()}>
            {busy ? "Saving…" : "Save reorder point"}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setDraft(undefined)}>Cancel</Button>
      </div>
    </div>
  );
}
