import type { TestConvex } from "convex-test";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { api, internal } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { MutationCtx } from "convex/_generated/server";
import { insertBranch, PRIMARY_BRANCH } from "../../convex/branches/model";
import { writeStockMovement } from "../../convex/commerce/private/stockLedger";
import { resolveCommerceSettings } from "../../convex/commerce/validators";
import { termsOf } from "../../convex/pos/private/paymentCommerce";
import type schema from "../../convex/schema";
import { STOCK_ITEMS, STOCKTAKE_ITEMS, type StockItem } from "./stock-catalogue";
import { jobIsOpen, STOCK_NOW, type StockClock } from "./stock-clock";
import { STOCK_PEOPLE, type StockPerson, type StockScenario } from "./stock-people";

const TILL = "front-desk-koh-samui";
export const stockIdentity = (person: StockPerson) => ({
  email: STOCK_PEOPLE[person], emailVerified: true, tokenIdentifier: `https://test.clerk.dev|${STOCK_PEOPLE[person]}`,
});

type Test = TestConvex<typeof schema>;
type VariantId = Id<"productVariants">;
const baht = (amount: number) => Math.round(amount * 100);
const { stock, purchasing, stockExpansion, stockCount, stockValuation } = api.commerce;

/** Fills an empty database through the app's own mutations, moving `clock` from 1 October to STOCK_NOW. */
export async function seedStock(t: Test, clock: StockClock, scenario: StockScenario) {
  /** The Bangkok moment the next writes happen at. */
  const at = (day: string, time: string) => { clock.now = Date.parse(`${day}T${time}:00+07:00`); };
  let keys = 0;
  const key = () => `stock-seed-${++keys}`;
  const run = <Ref extends FunctionReference<"mutation">>(person: StockPerson, ref: Ref, args: FunctionArgs<Ref>) =>
    t.withIdentity(stockIdentity(person)).mutation(ref as FunctionReference<"mutation">, args) as Promise<FunctionReturnType<Ref>>;
  /** Jobs the last writes scheduled (valuing stock, preparing a count) run before the next day starts. */
  async function settle() {
    do {
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      await t.finishInProgressScheduledFunctions();
    } while ((await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).some(jobIsOpen));
  }

  at("2026-10-01", "08:00");
  const { branchId, otherBranchId, categories } = await t.run(seedShop);
  const finish = async () => {
    await settle();
    clock.now = STOCK_NOW;
    return { branchId, otherBranchId };
  };
  if (scenario === "empty") return finish();

  // Products, as a stock lead adds them; items of one product are its variants.
  const items = scenario === "stocktake" ? STOCKTAKE_ITEMS : STOCK_ITEMS;
  at("2026-10-01", "09:00");
  const products = new Map<string, StockItem[]>();
  for (const item of items) products.set(item.product, [...products.get(item.product) ?? [], item]);
  for (const [name, variants] of products) {
    await run("lead", stock.saveProduct, {
      branchId, categoryId: categories[variants[0].category], name, vatProfile: "standard",
      variants: variants.map((item) => ({
        label: item.label, sku: item.sku, price: baht(item.price), stockUnit: item.unit,
        ...(item.barcode ? { barcode: item.barcode } : {}), ...(item.pack ? { purchasePack: item.pack } : {}),
      })),
    });
  }
  await settle();
  const ids = new Map((await t.run((ctx) => ctx.db.query("productVariants").collect())).map((variant) => [variant.sku, variant._id]));
  const item = (name: string) => items.find((row) => row.key === name)!;
  const id = (name: string) => ids.get(item(name).sku)!;

  // The owner starts valuation, then enters the opening stock: by lot where lots are tracked.
  at("2026-10-01", "10:00");
  const overview = await t.withIdentity(stockIdentity("owner")).query(stockValuation.overview, { branchId });
  if (!overview.canRead) throw new Error("The owner reads costs");
  await run("owner", stockValuation.start, { method: "fifo", reason: "Agreed with the accountant", settingsRevision: overview.settingsRevision, key: key() });
  await settle();
  const opening = (row: StockItem, quantity: number) =>
    ({ variantId: id(row.key), quantity, expectedRevision: 0, ...(row.noCost ? {} : { unitCost: baht(row.cost) }) });
  for (const row of items.filter((candidate) => candidate.lots)) {
    await run("owner", stockExpansion.enableLotTracking, { branchId, variantId: id(row.key) });
    const [first, ...later] = row.lots!;
    await run("owner", stock.postOperation, {
      branchId, kind: "opening", operationKey: key(), lines: [{ ...opening(row, first.units), lotReceipt: lot(first) }],
    });
    for (const next of later) {
      await run("owner", purchasing.receiveWithoutOrder, {
        branchId, reason: "Stock from the old storeroom", operationKey: key(),
        lines: [{ variantId: id(row.key), accepted: next.units, unitCost: baht(row.cost), lotReceipt: lot(next) }],
      });
    }
  }
  const post = async (branch: Id<"branches">, lines: ReturnType<typeof opening>[]) => {
    for (let index = 0; index < lines.length; index += 50) {
      await run("owner", stock.postOperation, { branchId: branch, kind: "opening", operationKey: key(), lines: lines.slice(index, index + 50) });
    }
  };
  await post(branchId, items.filter((row) => row.open).map((row) => opening(row, row.open!)));
  await post(otherBranchId, items.filter((row) => row.phuket && !row.lots).map((row) => opening(row, row.phuket!)));
  await settle();
  for (const row of items.filter((candidate) => candidate.reorder)) {
    await run("lead", stock.setReorderPoint, { branchId, variantId: id(row.key), quantity: row.reorder!, expectedRevision: 0 });
  }
  await goLive();
  if (scenario === "stocktake") return finish();

  /** A paid receipt from the till, written directly: these fixtures have no till. */
  async function sell(lines: [name: string, units: number][]) {
    const orderId = await t.run((ctx) => insertSale(ctx, branchId, ++receipts, lines.map(([name, units]) => ({
      variantId: id(name), name: item(name).product, units, price: baht(item(name).price),
    }))));
    await t.mutation(internal.commerce.stockMargins.refreshOrders, { orderIds: [orderId] });
    await settle();
  }
  let receipts = 1200;
  const levels = () => t.run((ctx) => ctx.db.query("stockLevels").withIndex("by_branchId_and_needsRecount", (q) => q.eq("branchId", branchId)).collect());
  const level = async (variantId: VariantId) => (await levels()).find((row) => row.variantId === variantId)!;
  const adjust = async (name: string, quantity: number, reasonCode: string, reason?: string) => run("lead", stock.postOperation, {
    branchId, kind: "adjust", reasonCode, ...(reason ? { reason } : {}), operationKey: key(),
    lines: [{ variantId: id(name), quantity, expectedRevision: (await level(id(name))).revision }],
  });
  async function order(supplier: string, expectedDate: string | undefined, lines: [name: string, quantity: number][], issue = true) {
    const draft = await run("buyer", purchasing.saveOrder, {
      branchId, supplierId: suppliers.get(supplier)!, expectedDate, operationKey: key(),
      lines: lines.map(([name, quantity]) => ({ variantId: id(name), quantity, unitCost: baht(item(name).cost) })),
    });
    const orderId = draft.id as Id<"purchaseOrders">;
    if (issue) await run("buyer", purchasing.issuePurchaseOrder, { orderId, expectedRevision: draft.revision!, operationKey: key() });
    return orderId;
  }
  /** Receives an order as the receiver does: `accepted` units per line, in the order's line order. */
  async function deliver(orderId: Id<"purchaseOrders">, accepted: number[], held: { name: string; quantity: number; reason: string }[] = []) {
    const detail = await t.withIdentity(stockIdentity("receiver")).query(purchasing.order, { orderId });
    await run("receiver", purchasing.receivePurchaseOrder, {
      orderId, expectedIssuedRevision: detail.order.issuedRevision, operationKey: key(), deliveryReference: `DN-${++deliveries}`,
      lines: detail.lines.map((line, index) => ({ orderLineId: line._id, accepted: accepted[index] })),
      ...(held.length ? { held: held.map(({ name, ...rest }) => ({ variantId: id(name), ...rest })) } : {}),
    });
    await settle();
  }
  let deliveries = 4400;
  const receiveDirect = async (name: string, accepted: number, reason: string, more: { unitCost?: number; lotReceipt?: { code: string; expiresAt: number } } = {}) => {
    await run("receiver", purchasing.receiveWithoutOrder, {
      branchId, reason, operationKey: key(), lines: [{ variantId: id(name), accepted, ...more }],
    });
    await settle();
  };
  const request = async (note: string, needBy: string, lines: [name: string, quantity: number][]) => {
    const draft = await run("requester", purchasing.saveRequest, {
      branchId, note, needBy, operationKey: key(), lines: lines.map(([name, quantity]) => ({ variantId: id(name), quantity })),
    });
    const requestId = draft.id as Id<"purchaseRequests">;
    await run("requester", purchasing.submitRequestForApproval, { requestId, expectedRevision: draft.revision!, operationKey: key() });
    return requestId;
  };

  at("2026-10-02", "09:30");
  const suppliers = new Map<string, Id<"suppliers">>();
  for (const [name, contactName, email] of [
    ["Andaman Linen Supply", "Khun Dao", "orders@andaman-linen.example.com"], ["Island Spa Supplies", "Khun Lek", "sales@island-spa.example.com"],
    ["Blue Coast Beverages", "Khun Tan", "orders@blue-coast.example.com"], ["Samui Fruit & Nut", "Khun Pim", "hello@fruit-nut.example.com"],
  ]) {
    suppliers.set(name, (await run("buyer", purchasing.addSupplier, { branchId, name, contactName, email, operationKey: key() })).id as Id<"suppliers">);
  }
  // October: a delivery from each supplier, sales, and the odd broken bottle.
  at("2026-10-05", "11:00");
  const firstFruit = await order("Samui Fruit & Nut", "2026-10-07", [["mango", 12], ["cashew", 12]]);
  const firstLinen = await order("Andaman Linen Supply", "2026-10-08", [["bathTowel", 12]]);
  at("2026-10-07", "10:10");
  await deliver(firstFruit, [12, 12]);
  await sell([["tote", 2], ["sunscreen", 1], ["candle", 3]]);
  at("2026-10-08", "09:40");
  await deliver(firstLinen, [12]);
  at("2026-10-12", "15:20");
  await sell([["hat", 1], ["teeM", 2], ["lemongrass", 2], ["mango", 6]]);
  await adjust("diffuser", -1, "damaged");
  at("2026-10-19", "16:45");
  await sell([["candle", 2], ["coffee", 28], ["chocolate", 5], ["sarong", 2]]);
  await sell([["sparkling", 40], ["water", 30], ["cashew", 11]]);
  at("2026-10-26", "18:05");
  await sell([["shampoo", 14], ["afterSun", 2], ["tote", 1]]);
  await adjust("chocolate", -2, "expired");
  // Four items sold past zero: they need a recount, also after the next delivery.
  at("2026-10-28", "19:30");
  await sell([["sunscreen", 4], ["lager", 8], ["cashew", 8], ["coconutWater", 6]]);
  at("2026-10-29", "10:30");
  for (const [name, units] of [["sunscreen", 12], ["lager", 24], ["cashew", 20], ["coconutWater", 24]] as const) {
    await receiveDirect(name, units, "Bought at the market", { unitCost: baht(item(name).cost) });
  }
  // Last week's wrong adjustment: three tote bags "lost" that were on the display shelf.
  at("2026-10-30", "17:40");
  await adjust("tote", -3, "lost");
  // Three deliveries without a price, on top of the two opening balances without one.
  at("2026-10-31", "11:15");
  await receiveDirect("mango", 10, "Bought at the market, no receipt");
  await receiveDirect("greenTea", 40, "Sample from the supplier");
  await receiveDirect("snorkel", 2, "Bought at the market, no receipt");
  // A lot typed with this year instead of next.
  at("2026-11-02", "09:20");
  await receiveDirect("scrub", 12, "Rush delivery", { unitCost: baht(item("scrub").cost), lotReceipt: lot({ code: "TS-1126", expires: "2026-11-20" }) });

  at("2026-11-02", "14:00");
  const footSoak = await order("Island Spa Supplies", "2026-11-04", [["footSoak", 12]]);
  const hats = await order("Andaman Linen Supply", "2026-11-05", [["hat", 10]]);
  await order("Andaman Linen Supply", "2026-11-07", [["bathTowel", 24], ["handTowel", 24]]);
  await sell([["candle", 2], ["lemongrass", 1], ["teeL", 1], ["water", 12]]);
  // The order still needs these six; the box was opened, so they wait for the buyer.
  at("2026-11-04", "13:30");
  await deliver(footSoak, [6], [{ name: "footSoak", quantity: 6, reason: "Box opened, check the seals" }]);
  // The supplier sent six more hats than ordered.
  at("2026-11-05", "10:50");
  await deliver(hats, [10], [{ name: "hat", quantity: 6, reason: "More than we ordered" }]);
  await sell([["hat", 2], ["coffee", 6], ["chocolate", 3]]);

  // A count of eight shelf items, finished and waiting for the lead: five differ.
  at("2026-11-05", "15:00");
  const counted: [name: string, difference: number][] = [
    ["tonic", -4], ["greenTea", 0], ["eucalyptus", -1], ["afterSun", 1], ["teeS", 0], ["teeM", -2], ["teeL", 0], ["snorkel", -1],
  ];
  const sessionId = await run("lead", stockCount.startCount, {
    branchId, operationKey: key(), scope: { kind: "items", variantIds: counted.map(([name]) => id(name)) },
  });
  await settle();
  at("2026-11-06", "17:10");
  await countItems(sessionId, counted);

  at("2026-11-06", "09:10");
  await run("buyer", purchasing.saveOrder, {
    branchId, supplierId: suppliers.get("Blue Coast Beverages")!, expectedDate: "2026-11-12", operationKey: key(),
    lines: [{ variantId: id("tonic"), quantity: 48, unitCost: baht(item("tonic").cost) }],
  });
  const approved = await request("Minibar refill for the long weekend", "2026-11-13", [["mango", 24]]);
  at("2026-11-06", "11:00");
  await run("approver", purchasing.approvePurchaseRequest, { requestId: approved, expectedRevision: await requestRevision(approved), operationKey: key() });
  at("2026-11-07", "08:40");
  await request("Spa refill", "2026-11-14", [["faceMask", 40], ["eucalyptus", 6], ["coconutOil", 12]]);
  // 24 sarongs on their way from Phuket.
  at("2026-11-06", "16:00");
  const transferId = await run("requester", stockExpansion.createTransfer, {
    originId: otherBranchId, destinationId: branchId, requestId: key(), note: "For the boutique", lines: [{ variantId: id("sarong"), quantity: 24 }],
  });
  await run("buyer", stockExpansion.sendTransfer, { transferId, revision: 0 });
  // Ten minutes ago: five candles written off, but only one had broken.
  at("2026-11-07", "09:50");
  await adjust("candle", -5, "damaged");
  if (scenario === "lot-recount") {
    // A lot-tracked item flagged for a recount. Written directly: the day itself never leaves one flagged.
    await t.run(async (ctx) => {
      const level = await ctx.db.query("stockLevels")
        .withIndex("by_variantId_and_branchId", (q) => q.eq("variantId", id("jasmine")).eq("branchId", branchId)).unique();
      await ctx.db.patch(level!._id, { needsRecount: true });
    });
  }
  return finish();

  async function requestRevision(requestId: Id<"purchaseRequests">) {
    return (await t.withIdentity(stockIdentity("approver")).query(purchasing.request, { requestId })).request.revision;
  }
  async function countItems(session: Id<"stockCountSessions">, differences: [name: string, difference: number][]) {
    const { page } = await t.withIdentity(stockIdentity("receiver")).query(stockCount.countLines, {
      branchId, sessionId: session, paginationOpts: { numItems: 25, cursor: null },
    });
    const onHand = new Map((await levels()).map((row) => [row.variantId, row.onHand]));
    await run("receiver", stockCount.saveCounts, {
      branchId, sessionId: session,
      entries: page.map((line) => ({
        lineId: line._id, mode: "replace" as const, clientKey: key(), expectedRevision: line.revision,
        quantity: onHand.get(line.variantId)! + differences.find(([name]) => id(name) === line.variantId)![1],
      })),
    });
    await run("receiver", stockCount.sendCountForReview, { branchId, sessionId: session });
    await settle();
  }
  /** Stock selling is live, as the owner switches it on after the opening stock. */
  async function goLive() {
    at("2026-10-01", "17:00");
    // The till has loaded the new payments, which go-live asks for.
    await run("owner", api.commerce.paymentCutover.acknowledge, { deviceKey: TILL, loadedMode: "attempts", loadedRevision: 0 });
    const report = await t.withIdentity(stockIdentity("owner")).query(stock.goLiveChecks, {});
    await run("owner", stock.goLive, {
      key: key(), settingsRevision: report.settingsRevision, reason: "Opening stock entered",
      startModes: report.branches.map((branch) => ({ branchId: branch.branchId, expectedRevision: branch.policyRevision })),
    });
    await settle();
  }
}

const lot = ({ code, expires }: { code: string; expires: string }) => ({ code, expiresAt: Date.parse(`${expires}T00:00:00+07:00`) });

/** Branches, people, their stock roles and the shop's settings: what Settings writes, without its pages. */
async function seedShop(ctx: MutationCtx) {
  const branchId = await insertBranch(ctx, { ...PRIMARY_BRANCH }, "system:seed");
  const otherBranchId = await insertBranch(ctx, {
    ...PRIMARY_BRANCH, key: "phuket", slug: "phuket", name: "Phuket", issuer: { ...PRIMARY_BRANCH.issuer, branchCode: "00001" },
  }, "system:seed");
  const now = Date.now();
  const roles = { requester: false, approver: false, buyer: false, receiver: false, lead: false };
  for (const person of Object.keys(STOCK_PEOPLE) as StockPerson[]) {
    const staffGrantId = await ctx.db.insert("staffGrants", {
      role: person === "owner" ? "owner" : "manager", branchIds: person === "owner" ? [] : [branchId, otherBranchId],
      email: STOCK_PEOPLE[person], tokenIdentifier: stockIdentity(person).tokenIdentifier, revision: 1,
      createdAt: now, updatedAt: now, updatedByEmail: "system:seed",
    });
    if (person === "none") continue;
    for (const branch of [branchId, otherBranchId]) {
      await ctx.db.insert("stockGrants", {
        branchId: branch, staffGrantId, revision: 1, changedBy: "system:seed", changedAt: now,
        roles: person === "owner" ? { requester: true, approver: true, buyer: true, receiver: true, lead: true } : { ...roles, [person]: true },
      });
    }
  }
  for (const branch of [branchId, otherBranchId]) {
    await ctx.db.insert("stockBranchPolicies", { branchId: branch, directOrder: true, directReceipt: true, revision: 1, changedBy: "system:seed", changedAt: now });
  }
  const settings = resolveCommerceSettings(null);
  await ctx.db.insert("commerceSettings", { key: "default", ...settings, paymentsMode: "attempts", cutover: { pausedAt: now, activatedAt: now, actor: "system:seed", revision: 0 } });
  const categories: Record<string, Id<"productCategories">> = {};
  for (const [sort, name] of ["Spa", "Linen", "Minibar", "Retail"].entries()) {
    categories[name] = await ctx.db.insert("productCategories", { name, sort });
  }
  return { branchId, otherBranchId, categories };
}

type SaleLine = { variantId: VariantId; name: string; units: number; price: number };
/** One paid receipt with its stock movements, keyed as the till keys them. A sale may go below zero (Warn mode). */
async function insertSale(ctx: MutationCtx, branchId: Id<"branches">, receiptNumber: number, lines: SaleLine[]) {
  const now = Date.now();
  const total = lines.reduce((sum, line) => sum + line.units * line.price, 0);
  const settings = resolveCommerceSettings(null);
  const orderId = await ctx.db.insert("orders", {
    orderNumber: receiptNumber, receiptNumber, currency: "THB", status: "paid", itemCount: lines.length, hasItems: true, stockBranchId: branchId,
    total, due: 0, revision: 1, paidAt: now, createdBy: "till", createdAt: now, updatedAt: now, vatVersion: 2,
  });
  for (const line of lines) {
    const { movementId } = await writeStockMovement(ctx, {
      branchId, variantId: line.variantId, delta: -line.units, kind: "sale", actor: "mint@example.com", actorLabel: "mint@example.com",
      sourceKey: `sale:${orderId}:${line.variantId}`, sourceId: orderId, sourceRef: String(receiptNumber), allowNegative: true,
    });
    const paidShare = line.units * line.price;
    const share = { paidShare, vatBase: paidShare, returnedAmount: 0, returnedUnits: 0, tenderCells: [] };
    await ctx.db.insert("orderLines", {
      orderId, kind: "product", name: line.name, currency: "THB", qty: line.units, unitPrice: line.price, catalogUnitPrice: line.price,
      createdAt: now, variantId: line.variantId,
      saleSnapshot: {
        label: line.name, settingsRevision: settings.revision, terms: termsOf(settings), ...share, chosenVariants: [], goodwillDiscounts: [],
        contents: [{ contentKey: "product", label: line.name, units: line.units, ...share, vatProfile: "standard", stockMovementId: movementId }],
      },
    });
  }
  return orderId;
}
