import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { MAX_TRANSFER_LINES } from "convex/shared/commerce/caps";
import { useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Callout, EditorSheet, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useStoredState } from "@/lib/use-stored-state";
import { createOperationKey, parseStockError, parseWholeQuantity } from "./stock-format";
import type { StockLineDraft } from "./stock-types";
import { useStockDirtyGuard } from "./StockFormGuard";
import { useOpeningGuard } from "./use-opening-guard";
import { StockLineEditor, type StockLineFieldErrors } from "./StockLineEditor";
import { StockVariantPickerDialog } from "./StockVariantPicker";
import { SheetScanCheck } from "./scan/SheetScanCheck";

type TransferDetail = NonNullable<FunctionReturnType<typeof api.commerce.stockExpansion.transferDetail>>;

export function CreateTransferSheet({
  originId,
  originName,
  destinations,
  onClose,
  onCreated,
  draft,
  initialLines,
  archivedItem = false,
  leftOut,
  archived,
  fromReceiptId,
}: {
  draft?: TransferDetail;
  /** Items the new draft starts with (a shortcut from another view); an edit starts from its own lines. */
  initialLines?: readonly StockLineDraft[];
  /** The item the shortcut named can't be transferred, so the sheet says why it starts without it. */
  archivedItem?: boolean;
  /** Items the shortcut couldn't fit into one transfer, named so none is dropped unseen. */
  leftOut?: readonly string[];
  /** Items the shortcut left out because they are archived. */
  archived?: readonly string[];
  /** The delivery the shortcut started from, kept on the transfer. */
  fromReceiptId?: Id<"supplierReceipts">;
  originId: Id<"branches">;
  originName: string;
  destinations: readonly { id: Id<"branches">; name: string }[];
  onClose: () => void;
  /** `sent`: it left at once, with this many units to that branch. Otherwise it is a draft. */
  onCreated: (transferId: Id<"stockTransfers">, sent?: { units: number; branch: string }) => void;
}) {
  const createTransfer = useMutation(api.commerce.stockExpansion.createTransfer);
  const editTransfer = useMutation(api.commerce.stockExpansion.editTransfer);
  const sendTransfer = useMutation(api.commerce.stockExpansion.sendTransfer);
  const t = useTranslations("Commerce.stock.transfers");
  const ask = useConfirm();
  const access = useQuery(api.commerce.stock.access, draft ? "skip" : { branchId: originId });
  // Creating needs the requester role and sending the buyer role: without the second, the sheet makes the draft.
  const canSend = !draft && access?.buyer === true;
  // The branch this one sent to last, while it is still a choice.
  const [lastDestination, rememberDestination] = useStoredState(`stock-transfer-to:${originId}`, "");
  const originalDestination = draft?.transfer.destinationId ??
    (destinations.some((branch) => branch.id === lastDestination) ? lastDestination : destinations[0]?.id ?? "");
  const [chosenDestination, setDestinationId] = useState<string | null>(null);
  const destinationId = chosenDestination ?? originalDestination;
  const [note, setNote] = useState(draft?.transfer.note ?? "");
  const [lines, setLines] = useState<StockLineDraft[]>(() => draft?.lines.map((line) => ({
    variantId: line.variantId, productName: line.productName ?? "Item", variantLabel: line.label ?? "",
    sku: line.sku, onHand: line.onHand, quantityText: String(line.quantity),
  })) ?? [...(initialLines ?? [])]);
  const [lineErrors, setLineErrors] = useState<StockLineFieldErrors>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pendingCreate = useRef<{ payload: string; requestId: string } | null>(null);
  const availability = useQuery(api.commerce.stockExpansion.transferAvailability,
    lines.length ? { branchId: originId, variantIds: lines.map((line) => line.variantId) } : "skip");

  const originalLines = draft
    ? draft.lines.map((line) => [line.variantId, String(line.quantity)])
    : (initialLines ?? []).map((line) => [line.variantId, line.quantityText]);
  /** The draft this sheet already saved because the send was refused: the next try sends or edits it, never a second one. */
  const [saved, setSaved] = useState<{ id: Id<"stockTransfers">; revision: number; payload: string; form: string } | null>(null);
  const form = JSON.stringify([destinationId, note.trim(), lines.map((line) => [line.variantId, line.quantityText])]);
  const isDirty = saved ? saved.form !== form : destinationId !== originalDestination || note.trim() !== (draft?.transfer.note ?? "") ||
    JSON.stringify(lines.map((line) => [line.variantId, line.quantityText])) !== JSON.stringify(originalLines);
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);
  // Opened from an item's link it is ready to send: the second tap of a double tap on that link does nothing.
  const justOpened = useOpeningGuard(Boolean(initialLines?.length) && access !== undefined);

  async function submit(send: boolean) {
    setError("");
    const errs: StockLineFieldErrors = {};
    let firstInvalidId: string | undefined;
    if (!destinationId) {
      setError("Choose a destination branch.");
      return;
    }
    if (lines.length === 0) {
      setError("Add at least one item to transfer.");
      return;
    }
    const payloadLines: { variantId: Id<"productVariants">; quantity: number }[] = [];
    for (const line of lines) {
      const parsed = parseWholeQuantity(line.quantityText, { allowZero: false });
      if (!parsed.ok || !parsed.value) {
        errs[line.variantId] = { quantity: parsed.ok ? "Enter a quantity." : parsed.error };
        firstInvalidId ??= `transfer-line-qty-${line.variantId}`;
      } else {
        payloadLines.push({ variantId: line.variantId, quantity: parsed.value });
      }
    }
    setLineErrors(errs);
    if (Object.keys(errs).length > 0) {
      if (firstInvalidId) document.getElementById(firstInvalidId)?.focus();
      return;
    }

    const units = payloadLines.reduce((sum, line) => sum + line.quantity, 0);
    const destination = destinations.find((branch) => branch.id === destinationId)?.name ?? "";
    if (send && !await ask({
      title: t("confirmSend", { units, branch: destination }),
      description: t("confirmSendBody", { origin: originName, branch: destination, count: payloadLines.length, units }),
      confirmLabel: t("sendUnits", { units }),
      destructive: true,
    })) return;

    setSaving(true);
    let draftSaved = false;
    try {
      const content = { destinationId: destinationId as Id<"branches">, note: note.trim() || undefined, lines: payloadLines };
      const payload = JSON.stringify([content.destinationId, content.note, payloadLines.map((line) => [line.variantId, line.quantity]).sort()]);
      if (pendingCreate.current?.payload !== payload) {
        pendingCreate.current = { payload, requestId: createOperationKey("transfer-create") };
      }
      if (draft) {
        onCreated(await editTransfer({ ...content, transferId: draft.transfer._id, revision: draft.transfer.revision }));
        return;
      }
      let transfer = saved;
      if (!transfer) {
        transfer = { id: await createTransfer({ ...content, originId, requestId: pendingCreate.current.requestId, ...(fromReceiptId ? { fromReceiptId } : {}) }), revision: 0, payload, form };
      } else if (transfer.payload !== payload) {
        await editTransfer({ ...content, transferId: transfer.id, revision: transfer.revision });
        transfer = { id: transfer.id, revision: transfer.revision + 1, payload, form };
      }
      setSaved(transfer);
      rememberDestination(destinationId);
      if (send) {
        draftSaved = true;
        await sendTransfer({ transferId: transfer.id, revision: transfer.revision });
      }
      onCreated(transfer.id, send ? { units, branch: destination } : undefined);
    } catch (cause) {
      const { message, payload: refusal } = parseStockError(cause, draftSaved ? t("sendUnknown") : "Could not create transfer draft.");
      // Only a refusal says it wasn't sent. When the answer is lost it may have been, and trying again is safe.
      setError(!draftSaved ? message : refusal?.code ? t("notSent", { reason: message }) : t("sendUnknown"));
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      wide
      onClose={requestClose}
      header={
        <>
          <SheetTitle>{draft ? `Edit ${draft.transfer.reference}` : "New branch transfer"}</SheetTitle>
          <SheetDescription>Sending from {originName}. Stock deducts when the transfer is sent.</SheetDescription>
        </>
      }
    >
      <SheetForm
        onSubmit={(event: FormEvent) => { event.preventDefault(); if (!justOpened()) void submit(canSend); }}
        onCancel={requestClose}
        saving={saving}
        error={error}
        submitDisabled={!draft && access === undefined}
        submitLabel={draft ? "Save draft changes" : canSend ? t("createSend") : "Create transfer draft"}
        footerSummary={canSend ? (
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => void submit(false)}>{t("saveDraft")}</Button>
        ) : !draft && access ? t("buyerSends") : undefined}
      >
        <SheetScanCheck branchId={originId} />
        {archivedItem && !lines.length ? <Callout tone="warning">{t("archivedItem")}</Callout> : null}
        {leftOut?.length ? <Callout tone="warning">One transfer takes {MAX_TRANSFER_LINES} items. Not in this one: {leftOut.join(", ")}.</Callout> : null}
        {archived?.length ? <Callout tone="warning">Archived, so not in this transfer: {archived.join(", ")}.</Callout> : null}

        <div className="grid gap-1.5">
          <Label htmlFor="transfer-dest">Destination branch</Label>
          <Select value={destinationId} onValueChange={setDestinationId}>
            <SelectTrigger id="transfer-dest">
              <SelectValue placeholder="Choose destination" />
            </SelectTrigger>
            <SelectContent>
              {destinations.map((dest) => (
                <SelectItem key={dest.id} value={dest.id}>
                  {dest.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <StockLineEditor
          lines={lines}
          onChange={(next) => {
            setLines(next);
            setLineErrors({});
          }}
          lineErrors={lineErrors}
          onAddClick={() => setPickerOpen(true)}
          addLabel="Add item"
          maxLines={MAX_TRANSFER_LINES}
          idPrefix="transfer-line"
        />

        {availability?.map((row) => {
          const item = lines.find((line) => line.variantId === row.variantId);
          return item ? (
            <p key={row.variantId} className="text-sm text-muted-foreground">
              {item.sku || item.productName} · On hand {row.onHand} · Dispatchable {row.sellable}
              {Number(item.quantityText) > row.sellable ? " · Requested quantity exceeds stock available after holds and expiry." : ""}
            </p>
          ) : null;
        })}
        <div className="grid gap-1.5">
          <Label htmlFor="transfer-note">Note (optional)</Label>
          <Input
            id="transfer-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Dispatch reference or driver note"
          />
        </div>
      </SheetForm>
      {/* Inside the sheet: beside it, a tap that closes the picker on a phone also counts as a tap outside the sheet. */}
      <StockVariantPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        branchId={originId}
        selectedIds={lines.map((line) => line.variantId)}
        maxLines={MAX_TRANSFER_LINES}
        title="Add items to transfer"
        onSelectMany={(items) => {
          setLines((current) => [
            ...current,
            ...items.map((item) => ({
              variantId: item.variantId,
              productName: item.productName,
              variantLabel: item.label,
              sku: item.sku,
              onHand: item.onHand,
              quantityText: "1",
            })),
          ]);
        }}
      />
    </EditorSheet>
  );
}
