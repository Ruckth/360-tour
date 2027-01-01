// @vitest-environment edge-runtime
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { expect, it } from "vitest";
import { countWhileSelling } from "@/components/stock/CountExamples";
import { goodsSplit } from "@/components/stock/GoodsSplit";
import { writeStockMovement } from "../../convex/commerce/private/stockLedger";
import { addCountStaff, countBase, fakeCountTimers, seedCountItem } from "../../convex/testing/stockCount.test-support";

// What the stock sheets draw beforehand, against what the server then does with the same numbers.
fakeCountTimers();

const count = api.commerce.stockCount, orders = api.commerce.purchasing;
let sequence = 0;
const operationKey = () => `drawing-${++sequence}`;

async function shop(onHand: number) {
  const base = await countBase(), { t, branchId } = base;
  const robe = await t.run(async (ctx) => {
    await addCountStaff(ctx, { email: "ploy@example.com", tokenIdentifier: "lead", role: "manager", branchIds: [branchId], roles: { lead: true, receiver: true, buyer: true } });
    await ctx.db.insert("stockBranchPolicies", { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: "owner", changedAt: 1 });
    const categoryId = await ctx.db.insert("productCategories", { name: "Spa shop", sort: 0 });
    return await seedCountItem(ctx, branchId, categoryId, { name: "Robe", sku: "ROB-1", onHand });
  });
  const sell = (units: number) => t.run((ctx) => writeStockMovement(ctx, { branchId, variantId: robe, delta: -units, kind: "sale", sourceKey: operationKey(), actor: "till" }));
  return { ...base, robe, sell };
}

it.each([
  { start: 10, soldBefore: 1, counted: 8, soldAfter: 2 },
  { start: 10, soldBefore: 2, counted: 11, soldAfter: 1 },
])("a count while the shop sells: $start, $soldBefore sold, $counted counted, $soldAfter sold", async (story) => {
  const { lead, branchId, robe, sell, start, lines, level, drain } = await shop(story.start);
  const drawn = countWhileSelling(story);
  const sessionId = await start({ scope: { kind: "items", variantIds: [robe] } });
  await sell(story.soldBefore);
  const [line] = await lines(sessionId);
  await lead.mutation(count.saveCounts, { branchId, sessionId, entries: [{ lineId: line._id, quantity: story.counted, mode: "replace", clientKey: operationKey(), expectedRevision: line.revision }] });
  await sell(story.soldAfter);
  await lead.mutation(count.sendCountForReview, { branchId, sessionId });
  const { page: [row] } = await lead.query(count.countReviewLines, { branchId, sessionId, paginationOpts: { numItems: 5, cursor: null } });
  expect(row).toMatchObject({ systemAtCount: drawn.atCount, diff: drawn.diff, afterPosting: drawn.after });
  await lead.mutation(count.setCountReasons, { branchId, sessionId, entries: [{ lineId: row._id, reasonCode: "entry_error", expectedRevision: row.revision }] });
  const { revision } = await lead.query(count.countReview, { branchId, sessionId });
  await lead.mutation(count.approveCount, { branchId, sessionId, operationKey: operationKey(), expectedRevision: revision, confirmSelfApproval: true });
  await drain();
  expect((await level(robe))!.onHand).toBe(drawn.after);
});

it.each([
  { accepted: 24, rejected: 0 },
  { accepted: 20, rejected: 4 },
  { accepted: 0, rejected: 3 },
  { accepted: 5, rejected: 0 },
])("a delivery of 24 due, $accepted accepted and $rejected rejected", async ({ accepted, rejected }) => {
  const { lead, branchId, robe, level } = await shop(23);
  const supplierId = (await lead.mutation(orders.addSupplier, { branchId, name: "Coastal Supply", phone: "0800", operationKey: operationKey() })).id as Id<"suppliers">;
  const draft = await lead.mutation(orders.saveOrder, { branchId, supplierId, lines: [{ variantId: robe, quantity: 24, unitCost: 5_000 }], operationKey: operationKey() });
  const orderId = draft.id as Id<"purchaseOrders">;
  await lead.mutation(orders.issuePurchaseOrder, { orderId, expectedRevision: draft.revision!, operationKey: operationKey() });
  const before = await lead.query(orders.order, { orderId });
  const drawn = goodsSplit({ due: before.lines[0].due, accepted, rejected, onHand: (await level(robe))!.onHand });
  await lead.mutation(orders.receivePurchaseOrder, {
    orderId, expectedIssuedRevision: before.order.issuedRevision, operationKey: operationKey(),
    lines: [{ orderLineId: before.lines[0]._id, accepted, ...(rejected ? { rejected, rejectReasonCode: "damaged" as const } : {}) }],
  });
  expect((await lead.query(orders.order, { orderId })).lines[0].due).toBe(drawn.stillDue);
  expect((await level(robe))!.onHand).toBe(drawn.after);
  expect(drawn).toMatchObject({ intoStock: accepted, before: 23 });
});
