import { ConvexProvider } from "convex/react";
import { SelectField } from "@/components/ui/select-field";
import { useMemo, useState } from "react";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { UnsavedChangesBlocker } from "@/hooks/use-unsaved-guard";
import { Button } from "@/components/ui/button";
import commerceEn from "../../../messages/commerce/en.json";
import { CheckoutStaffControls } from "./ApprovalsPanel";
import { CheckoutBackendProvider, type OrderId } from "./backend";
import { CheckoutView } from "./CheckoutView";
import { CommerceMessages } from "./commerce-messages";
import { COMMERCE_RECEIPT_ID, COMMERCE_REDEMPTION_ID, commerceReceipt, commerceRedemptionReceipt } from "./design/commerce-receipt";
import { previewDetails, previewQueue } from "./design/commerce-approvals";
import { checkoutDesignStates, commerceDesignStates, createFixtureBackend, type CannedAnswer, type CheckoutDesignState, type CommerceDesignState } from "./fixture-backend";
import { ReceiptView } from "./ReceiptView";

/**
 * Dev-only: the real checkout and receipt on canned view states, no sign-in or Convex needed.
 * `embedded` drops the preview banner so it can sit in the admin shell like the real page.
 * Commerce picks one of the plan's commerce states (every switch Off in the dark state, as production
 * ships); without one the backend has no commerce, exactly as today's checkout.
 */
// The pickers are touch targets too: at least 44 × 44 px, label and select alike.
const PICKER_LABEL = "flex min-h-11 items-center gap-2";

const COMMERCE_RECEIPTS = new Set<OrderId>([COMMERCE_RECEIPT_ID, COMMERCE_REDEMPTION_ID]);

export function CheckoutPreview({ embedded = false, initial }: { embedded?: boolean; initial?: { commerce?: CommerceDesignState; receipt?: boolean | "redemption" } }) {
  const [state, setState] = useState<CheckoutDesignState>("empty");
  const [commerce, setCommerce] = useState<CommerceDesignState | null>(initial?.commerce ?? null);
  const backend = useMemo(() => previewBackend(state, commerce), [state, commerce]);
  const [orderId, setOrderId] = useState<OrderId | null>(null);
  const [receiptId, setReceiptId] = useState<OrderId | null>(initial?.commerce && initial.receipt ? (initial.receipt === "redemption" ? COMMERCE_REDEMPTION_ID : COMMERCE_RECEIPT_ID) : null);

  return (
    // ReceiptView guards refund drafts with a confirm dialog, so the standalone preview needs the provider too.
    <CommerceMessages messages={commerceEn}>
    <ConfirmProvider>
    {/* Standalone, nothing else asks before leaving; embedded, the admin frame's blocker does. */}
    {embedded ? null : <UnsavedChangesBlocker />}
    <ConvexProvider client={backend.client}>
    <CheckoutBackendProvider backend={backend}>
      {/* Checkout and receipt follow the app's light or dark theme, as under the admin shell. */}
      <div className={embedded ? "flex min-h-0 flex-1 flex-col" : "flex h-dvh flex-col bg-background text-foreground"}>
        {embedded ? null : (
          <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4 text-sm print:hidden">
            <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">Preview · sample data</span>
            <span className="font-semibold">{receiptId ? "Receipt" : "Checkout"}</span>
          </header>
        )}
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-4 py-2 text-sm print:hidden">
          <label className={PICKER_LABEL}>
            Design state
            <SelectField className="h-11 w-auto" value={state} onValueChange={chosen => {
              const design = checkoutDesignStates.find(({ key }) => key === chosen);
              if (!design) return;
              setState(design.key);
              setOrderId(design.orderId);
              setReceiptId(null);
            }}
              options={checkoutDesignStates.map(({ key }) => ({ value: key, label: key }))}
            />
          </label>
          <label className={PICKER_LABEL}>
            Commerce
            <SelectField className="h-11 w-auto" data-testid="commerce-state" value={commerce ?? ""} onValueChange={chosen => {
              const next = commerceDesignStates.find((key) => key === chosen) ?? null;
              setCommerce(next);
              if (!next && receiptId && COMMERCE_RECEIPTS.has(receiptId)) setReceiptId(null);
            }}
              options={[{ value: "", label: "none (today)" }, ...commerceDesignStates.map(key => ({ value: key, label: key }))]}
            />
          </label>
          {commerce ? (
            <>
              {/* Voucher value sold, and voucher value spent: v27 never mixes them on one sale. */}
              <Button type="button" variant="outline" size="sm" className="h-11" onClick={() => setReceiptId(COMMERCE_RECEIPT_ID)}>Commerce receipt · issued</Button>
              <Button type="button" variant="outline" size="sm" className="h-11" onClick={() => setReceiptId(COMMERCE_REDEMPTION_ID)}>Commerce receipt · voucher spend</Button>
              <CheckoutStaffControls />
            </>
          ) : null}
          <span className="text-muted-foreground">Read only · use local checkout for interactions</span>
        </div>
        {receiptId ? (
          <div className="flex min-h-0 flex-1 overflow-y-auto">
            <ReceiptView
              orderId={receiptId}
              onNewSale={() => { setReceiptId(null); setOrderId(null); }}
              onOpenOrder={(id) => { setReceiptId(null); setOrderId(id); }}
            />
          </div>
        ) : (
          <CheckoutView orderId={orderId} onOrderChange={setOrderId} onPaid={setReceiptId} />
        )}
      </div>
    </CheckoutBackendProvider>
    </ConvexProvider>
    </ConfirmProvider>
    </CommerceMessages>
  );
}

/**
 * The fixture backend, plus (with a commerce state) the commerce receipt and approvals of both
 * shapes, until W1·L1 and W1·L3's readers land in the fixture itself.
 */
/** `answers` replaces the preview's answer for those functions (by name). */
export function previewBackend(state: CheckoutDesignState, commerce: CommerceDesignState | null, answers: Record<string, CannedAnswer> = {}) {
  if (!commerce) return createFixtureBackend(state, undefined, answers);
  return createFixtureBackend(state, commerce, {
    "pos/orders:getOrder": (args, canned) => (args.orderId === COMMERCE_RECEIPT_ID ? commerceReceipt : args.orderId === COMMERCE_REDEMPTION_ID ? commerceRedemptionReceipt : canned(args)),
    "pos/staffApprovals:pendingPage": () => ({ page: previewQueue, isDone: true, continueCursor: "" }),
    "pos/staffApprovals:detail": (args) => previewDetails[args.requestId as string] ?? null,
    ...answers,
  });
}
