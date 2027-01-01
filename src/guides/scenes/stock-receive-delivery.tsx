import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { resortTodayIso } from "convex/shared/time";
import { StockPurchasingHubView } from "@/components/stock/StockPurchasingHubView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { DAY, sampleBranch, sampleStockRow } from "../sample/resort";
import type { SceneMaker } from "./scene";
import { stockAccess, stockPage } from "./stock";

/** Stock › Purchasing as a receiver sees it: four deliveries due, the bath order from Lotus Spa Supply at the door today. */
type Detail = FunctionReturnType<typeof api.commerce.purchasing.order>;
type Line = Detail["lines"][number];
type Order = Detail["order"];

export const receiveDelivery: SceneMaker = () => {
  const BRANCH = sampleBranch();
  const day = (from: number) => resortTodayIso(Date.now() + from * DAY);
  const line = (orderId: Order["_id"], sort: number, name: string, variantLabel: string, sku: string, ordered: number, more: Partial<Line> & { unit?: string } = {}): Line => {
    const { unit, ...rest } = more;
    return {
      _id: `gline-${sku}` as Line["_id"], _creationTime: 0, orderId, branchId: BRANCH.id, variantId: `gvariant-${sku}` as Line["variantId"],
      item: { productName: name, variantLabel, sku, stockUnit: unit }, ordered, cancelled: 0, accepted: 0, corrected: 0, returned: 0, rejected: 0, due: ordered, open: true, sort,
      ...rest,
    };
  };
  /** The order's own numbers follow its lines, as on the server. */
  const totals = (lines: Line[]) => {
    const sum = (pick: (item: Line) => number) => lines.reduce((total, item) => total + pick(item), 0);
    const acceptedUnits = sum((item) => item.accepted), dueUnits = sum((item) => item.due);
    return {
      lineCount: lines.length, openLineCount: lines.filter((item) => item.due > 0).length, orderedUnits: sum((item) => item.ordered), acceptedUnits, dueUnits,
      rejectedUnits: sum((item) => item.rejected), status: !dueUnits ? "received" : acceptedUnits ? "partially_received" : "ordered", phase: dueUnits ? "open" : "closed",
    } as const;
  };
  const order = (code: string, supplier: string, expected: number, linesOf: (id: Order["_id"]) => Line[]) => {
    const _id = `gorder-${code}` as Order["_id"], lines = linesOf(_id), issuedAt = Date.now() - 6 * DAY;
    const header: Order = {
      _id, _creationTime: issuedAt, branchId: BRANCH.id, reference: `PO-261219-${code}`, referenceCode: code, supplierId: `gsupplier-${code}` as Id<"suppliers">, supplier: { name: supplier },
      expectedDate: day(expected), issuedRevision: 1, revision: 2, createdByLabel: "Nok", createdAt: issuedAt, issuedAt, updatedAt: issuedAt, ...totals(lines),
    };
    return { header, lines };
  };
  let orders = [
    order("4WX9T", "Andaman Linen House", -1, (id) => [line(id, 0, "Bamboo towel", "White", "TOWEL-B", 40), line(id, 1, "Spa robe", "White / M", "ROBE-WM", 6)]),
    order("7KQ2M", "Lotus Spa Supply", 0, (id) => [
      line(id, 0, "Himalayan bath salt", "Fine", "SALT-F", 10, { unit: "kg" }),
      line(id, 1, "Coconut sugar scrub", "Refill", "SCRUB-R", 20, { unit: "kg", pack: { label: "Bag", size: 5 } }),
    ]),
    order("H3RCP", "Coral Candle Studio", 0, (id) => [line(id, 0, "Sandalwood candle", "Large", "CANDLE-SW", 24)]),
    order("M8VDN", "Green Hill Tea", 0, (id) => [line(id, 0, "Lemongrass tea", "Box of 20", "TEA-LG", 30)]),
    order("B6JYF", "Samui Glassware", 4, (id) => [line(id, 0, "Reed diffuser", "Jasmine", "DIFF-J", 12)]),
  ];

  const client = createFakeConvex([
    stockAccess({ receiver: true, canCount: true }),
    answer(api.commerce.stockToday.summary)(({ today }) => ({
      deliveriesDue: { count: orders.filter(({ header }) => header.phase === "open" && header.expectedDate! <= today).length, more: false },
      recount: undefined, expiredLots: undefined, transfersArriving: undefined, requestsToApprove: undefined, requestsToOrder: undefined,
      heldDeliveries: undefined, countsToReview: undefined,
    })),
    answer(api.commerce.purchasing.orders)(({ view }) => orders
      .filter(({ header }) => (view.kind === "due" ? header.phase === "open" && header.expectedDate! <= view.today : view.kind === "phase" && header.phase === view.phase))
      .map(({ header }) => ({ ...header, line: null, selfReceiptBlocked: false }))),
    answer(api.commerce.purchasing.order)(({ orderId }) => {
      const { header, lines } = orders.find((item) => item.header._id === orderId)!;
      return {
        order: header, lines, holds: [], acceptableHolds: [], addableRequestLines: [], sourceRequest: null, selfReceiptBlocked: false,
        issueDecision: { approve: false, sendBack: false }, overReceiptTolerancePct: 0, returnsAwaitingCredit: { count: 0, units: 0 },
        permissions: {
          requester: false, approver: false, buyer: false, receiver: true, lead: false, directOrder: false, directReceipt: false,
          separateReceiving: false, directOrderLimit: null, seeCosts: false,
        },
      };
    }),
    answer(api.commerce.stockExpansion.trackedItems)(() => []),
    // Each item on the shelf from before: what was taken in so far stands on top.
    answer(api.commerce.stock.selectedBalances)(({ variantIds }) => orders.flatMap(({ lines }) => lines)
      .filter((item) => variantIds.includes(item.variantId))
      .map(({ variantId, item, accepted }) => ({ ...sampleStockRow("towel", 6 + accepted), ...item, variantId, label: item.variantLabel }))),
  ], [
    write(api.commerce.purchasing.receivePurchaseOrder)(({ orderId, lines: received }) => {
      orders = orders.map((item) => {
        if (item.header._id !== orderId) return item;
        const lines = item.lines.map((before) => {
          const { accepted = 0, rejected = 0 } = received.find(({ orderLineId }) => orderLineId === before._id) ?? {};
          // Broken goods stay due: the supplier still owes them.
          const due = before.due - accepted;
          return { ...before, accepted: before.accepted + accepted, rejected: before.rejected + rejected, due, open: due > 0 };
        });
        return { lines, header: { ...item.header, ...totals(lines), revision: item.header.revision + 1, updatedAt: Date.now() } };
      });
      return { id: "greceipt" as Id<"supplierReceipts">, reference: "GR-261225-P5T8L", movementIds: [] };
    }),
  ]);

  return { client, role: "manager", start: "/admin/stock/purchasing", pages: { "/admin/stock/purchasing": stockPage(<StockPurchasingHubView />) } };
};
