import { IntlProvider } from "use-intl";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CheckoutStaffControls } from "@/components/checkout/ApprovalsPanel";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { ConvexProvider } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { notifyFixtureStore } from "./convex-mock";
import { CommerceMessages } from "@/components/checkout/commerce-messages";
import EditHistory from "@/components/checkout/EditHistory";
import { GiftSlip } from "@/components/checkout/GiftSlip";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import type { OrderId } from "@/components/checkout/types";
import { Screen } from "@/components/display/DisplayScreens";
import en from "../../messages/en.json";
import commerceEn from "../../messages/commerce/en.json";
import displayEn from "../../messages/display/en.json";
import { cannedCheckout, commerceDesignStates, type CommerceDesignState } from "../support/canned-checkout";
import { approvalQueue } from "../support/checkout-design/commerce-approvals";
import { COMMERCE_RECEIPT_ID, COMMERCE_REDEMPTION_ID, commerceReceipt } from "../support/checkout-design/commerce-receipt";
import "@/app.css";

/*
 * The checkout or a commerce receipt on canned data (tests/support/canned-checkout) in one commerce
 * design state, for layout checks of the reader screens. Query parameters:
 *   commerce=<state>  one of commerceDesignStates (dark is what production ships: every switch Off)
 *   receipt=1         open the issuance receipt (packages, products, a gift voucher, a covered visit) instead of checkout
 *   receipt=redemption  open the redemption receipt (goodwill credit and voucher spend) instead
 *   slip=1            the gift slip open over that receipt, as "Gift slip" leaves it (for its print check)
 *   theme=dark        dark app theme
 *   typed=<text>      append <text> (e.g. a full voucher code) to the issuance receipt's row names,
 *                     as staff might type it into a custom item
 *   queue=filtered    only the Approvals button, for a manager whose first page holds only their own
 *                     requests: the first page is empty with more to come, the next holds one discount
 *   display=order     the paired customer display on a room order, with <typed> appended to the extra
 *   unlimited=1       the issuance receipt's gift voucher never expires: getOrder sends it in
 *                     `unlimitedIssuedBenefits` with a null date (D20)
 *   history=publish   staff History for a package, from the backend's response for a five → six
 *                     session publish, a same-size substitution, the price-only control and a
 *                     change of eligible service (astra r4)
 *   history=cold      staff History as a cold open of a populated voucher arrives (astra r5): loading,
 *                     then the first page split by Convex (LoadingMore, no rows yet), then its rows
 *   history=cold-empty  the same steps for a voucher with no History, ending Exhausted with no rows
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const requested = params.get("commerce");
const commerce = commerceDesignStates.find((key) => key === requested) as CommerceDesignState | undefined;
const typed = params.get("typed");
if (typed) commerceReceipt.lines = commerceReceipt.lines.map((line) => ({ ...line, name: `${line.name} ${typed}` }));

if (params.get("unlimited") === "1" && commerceReceipt.commerce) {
  const sold = commerceReceipt.commerce.issuedBenefits.filter((benefit) => benefit.editHistory.targetType === "voucher" && benefit.contentKey === "voucher");
  commerceReceipt.commerce = {
    ...commerceReceipt.commerce,
    issuedBenefits: commerceReceipt.commerce.issuedBenefits.filter((benefit) => !sold.includes(benefit)),
    unlimitedIssuedBenefits: sold.map((benefit) => ({ ...benefit, issuedExpiresAt: null })) as never,
  };
}

/** commerce/history.staffPage rows, as the isolated backend returned them to the audit (r3). */
const staff = { actorName: "Ploy", reason: "other", reasonText: "Future sales" };
const session = (units: number, label?: string) => ({ contentKey: "massage", kind: "session", serviceIds: ["svc1"], units, ...(label ? { label } : {}) });
const publishRows = [
  { entryId: "qty", at: Date.UTC(2026, 10, 19, 0), fact: { key: "published" }, balance: null, before: { contents: [session(5)] }, after: { contents: [session(6)] }, staff },
  { entryId: "swap", at: Date.UTC(2026, 10, 18, 23), fact: { key: "published" }, balance: null, before: { contents: [session(5, "Massage 60")] }, after: { contents: [session(5, "Hot stone 60")] }, staff },
  { entryId: "price", at: Date.UTC(2026, 10, 18, 22), fact: { key: "published" }, balance: null, before: { price: 100000 }, after: { price: 120000 }, staff },
  // Astra r4 (audits/pr91-r4-astra-evidence/service-substitution.json): only the eligible service
  // changed. staffPage now names each stored service ID (convex/commerce/historyEvidence.test.ts).
  { entryId: "ms78asjbfrc9za866sp9sdxawx8jg3bf", at: 1795046402000, fact: { key: "published" }, balance: null,
    before: { contents: [{ contentKey: "massage", kind: "session", serviceIds: ["v574az9yevd878g3ttnq5vqrm58jh4qs"], units: 5, label: "Traditional Thai Massage" }] },
    after: { contents: [{ contentKey: "massage", kind: "session", serviceIds: ["v5716vh32a09k3mrge6ek8mrds8jgdax"], units: 5, label: "Aromatherapy Massage" }] },
    staff: { actorName: "Ploy", reason: "other", reasonText: "Updated eligible treatment" } },
];

function PublishHistory() {
  const backend = cannedCheckout("empty", "live", { "commerce/history:staffPage": () => ({ page: publishRows, isDone: true, continueCursor: "" }) });
  return (
    <CommerceMessages messages={commerceEn}>
      <ConvexProvider client={backend.client}>
        <div className="h-dvh bg-background" />
        <EditHistory target={{ targetType: "package", targetId: "fxpkggold" as never }} title="Gold Wellness" onClose={() => {}} />
      </ConvexProvider>
    </CommerceMessages>
  );
}

/** A cold open as Convex answers it, 250 ms apart: loading, then the first page split (SplitRequired, no rows yet), then its rows. */
function coldPages(rows: unknown[]) {
  let openedAt: number | undefined;
  return (args: Record<string, unknown>) => {
    if (openedAt === undefined) {
      openedAt = Date.now();
      setTimeout(notifyFixtureStore, 260);
      setTimeout(notifyFixtureStore, 520);
    }
    const at = Date.now() - openedAt;
    const { cursor } = args.paginationOpts as { cursor: string | null };
    if (at < 250) return undefined;
    if (at < 500) return cursor === null ? { page: [], isDone: false, continueCursor: "end", pageStatus: "SplitRequired", splitCursor: "mid" } : undefined;
    return cursor === null ? { page: rows, isDone: false, continueCursor: "mid" } : { page: [], isDone: true, continueCursor: "end" };
  };
}

function ColdHistory({ empty }: { empty: boolean }) {
  const [backend] = useState(() => cannedCheckout("empty", "live", { "commerce/history:staffPage": coldPages(empty ? [] : publishRows) }));
  return (
    <CommerceMessages messages={commerceEn}>
      <ConvexProvider client={backend.client}>
        <div className="h-dvh bg-background" />
        <EditHistory target={{ targetType: "voucher", targetId: "fxvoucher" as never }} title="Gift voucher" onClose={() => {}} />
      </ConvexProvider>
    </CommerceMessages>
  );
}

const waiting = approvalQueue.filter((row) => row.kind === "discount");
/** The server's pages for a promoted manager: their own 20 newer requests filter to nothing; the next page takes 300 ms. */
let nextAskedAt: number | undefined;
const filteredQueue = cannedCheckout("empty", "live", {
  "pos/staffApprovals:pendingPage": (args) => {
    if ((args.paginationOpts as { cursor: string | null }).cursor === null) return { page: [], isDone: false, continueCursor: "older" };
    if (nextAskedAt === undefined) {
      nextAskedAt = Date.now();
      setTimeout(notifyFixtureStore, 300);
    }
    return Date.now() - nextAskedAt < 300 ? undefined : { page: waiting, isDone: true, continueCursor: "" };
  },
});

function FilteredQueue() {
  const backend = filteredQueue;
  return (
    <CommerceMessages messages={commerceEn}>
      <ConfirmProvider>
        <ConvexProvider client={backend.client}>
          <div className="flex h-dvh flex-col bg-background text-foreground">
            <header className="flex h-16 items-center gap-3 border-b border-border px-4">
              <h1 className="flex-1 font-serif text-2xl font-semibold">Checkout</h1>
              <CheckoutStaffControls />
            </header>
          </div>
        </ConvexProvider>
      </ConfirmProvider>
    </CommerceMessages>
  );
}

const roomOrder = {
  state: "order", businessName: "Auralis Cove Retreat", customerFirstName: "Maya", orderNumber: 1048, currency: "THB",
  subtotal: 870000, discount: 0, coupon: null, deposit: 0, total: 870000, vat: 0, due: 870000, activeAt: Date.now(),
  lines: [
    { name: "Tideglass Pool Residence", detail: "1 night", qty: 1, unitPrice: 850000, price: 850000, discount: 0, couponDiscount: 0, total: 850000, deposit: 0 },
    { name: `Sunset cocktail ${typed ?? ""}`.trim(), detail: null, qty: 1, unitPrice: 20000, price: 20000, discount: 0, couponDiscount: 0, total: 20000, deposit: 0 },
  ],
} as const;

// The longest names both can have: the slip must still fit its one page.
const SLIP = { businessName: "Palm Bay Resort and Spa ".repeat(4).trim(), code: "GV-7K2M-Q9XD", amount: 200000, expiresAt: Date.parse("2027-12-28T00:00:00+07:00"), name: "Aunt Dao and Uncle Lek ".repeat(3).trim(), branchName: "Koh Samui" };

/** The receipt's package as pos/packages.detail answers a cashier: they may extend it, and ask a manager for the pause. */
const soldPackage: FunctionReturnType<typeof api.pos.packages.detail> = {
  grantId: "fxgrant" as never, revision: 2, name: "Gold Wellness", branchName: "Koh Samui", services: [{ serviceId: "fxthai" as never, name: "Thai massage" }], durationMins: [60],
  guest: null, state: "active", total: 5, paid: 5, goodwill: 0, used: 0, returned: 0, soldAt: Date.parse("2026-10-30T00:00:00+07:00"), expiresAt: Date.parse("2027-05-29T00:00:00+07:00"), pausedAt: null,
  passedOnAt: null, keepsValue: true, refund: { sessions: 5, amount: 540000 }, together: [], voucherInside: true, edits: [{ kind: "extend", route: "direct" }, { kind: "pause", route: "approval" }],
};

/** package=mixed: thirty sessions, every kind, sold with another service; package=ended: money that ends once it is extended. */
const PACKAGES: Record<string, Partial<typeof soldPackage>> = {
  mixed: { guest: { customerId: "fxmaya" as never, name: "Maximiliane Sonnenschein-Oberhauser" }, total: 28, used: 12, paid: 13, goodwill: 3, returned: 2, refund: { sessions: 13, amount: 1404000 },
    together: [{ services: ["Herbal compress and hot stone massage"], left: 5, paid: 4, goodwill: 1, refund: { sessions: 4, amount: 720000 } }], edits: [{ kind: "extend", route: "direct" }, { kind: "transfer", route: "direct" }] },
  ended: { state: "expired", keepsValue: false, expiresAt: Date.now() - 86_400_000, edits: [{ kind: "extend", route: "direct" }] },
};
const shownPackage = { ...soldPackage, ...PACKAGES[params.get("package") ?? ""] };

/** Checkout on the empty state, or (receipt=1 | redemption) a commerce receipt, with Approvals once a commerce state is set. */
function CommerceScreens() {
  const [backend] = useState(() => cannedCheckout("empty", commerce, { "pos/packages:detail": () => shownPackage }));
  const receipt = params.get("receipt");
  const [receiptId, setReceiptId] = useState(commerce && receipt === "1" ? COMMERCE_RECEIPT_ID : commerce && receipt === "redemption" ? COMMERCE_REDEMPTION_ID : null);
  const [orderId, setOrderId] = useState<OrderId | null>(null);
  return (
    <CommerceMessages messages={commerceEn}>
      <ConfirmProvider>
        <ConvexProvider client={backend.client}>
          <div className="flex h-dvh flex-col bg-background text-foreground">
            {commerce ? <div className="flex shrink-0 justify-end border-b border-border px-4 py-2"><CheckoutStaffControls /></div> : null}
            {receiptId ? (
              <div className="flex min-h-0 flex-1 overflow-y-auto">
                <ReceiptView orderId={receiptId} onNewSale={() => setReceiptId(null)} onOpenOrder={(id) => { setReceiptId(null); setOrderId(id); }} />
                {params.get("slip") === "1" ? <GiftSlip slip={SLIP} onClose={() => {}} /> : null}
              </div>
            ) : (
              <CheckoutView orderId={orderId} onOrderChange={setOrderId} onPaid={setReceiptId} />
            )}
          </div>
        </ConvexProvider>
      </ConfirmProvider>
    </CommerceMessages>
  );
}

const tree = params.get("queue") === "filtered" ? <FilteredQueue />
  : params.get("history") === "publish" ? <PublishHistory />
  : params.get("history")?.startsWith("cold") ? <ColdHistory empty={params.get("history") === "cold-empty"} />
  : params.get("display") === "order" ? (
    <IntlProvider locale="en" messages={displayEn} timeZone="Asia/Bangkok"><Screen state={(params.has("promptpay") ? { ...roomOrder, promptPay: { promptPayId: "0105555123450", accountName: "Cove Company Limited", amount: 434950 } } : roomOrder) as never} /></IntlProvider>
  ) : <CommerceScreens />;

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" messages={en} timeZone="Asia/Bangkok">
    <div data-fixture-ready="">{tree}</div>
  </IntlProvider>,
);
