// @vitest-environment edge-runtime
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { emptyStockRoles } from "convex/commerce/private/stockAccess";
import { writeStockMovement, type StockMovementInput } from "convex/commerce/private/stockLedger";
import schema from "convex/schema";
import { resortMonth } from "convex/shared/commerce/stockMargins";
import { addCountStaff } from "convex/testing/stockCount.test-support";
import { asTestOwner, seedTestBranch } from "convex/testing/staff.test-support";
import { createStockUndo, type PostedStockTarget } from "@/components/stock/stock-undo";

/** The Undo itself against the real endpoints, so what it posts is what the correction path does with it. */
const stock = api.commerce.stock;
const DAY = 86_400_000;
const methods = ["fifo", "average"] as const;

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(() => { vi.useRealTimers(); });

async function setup(method?: (typeof methods)[number]) {
  const t = convexTest(schema, import.meta.glob("/convex/**/*.ts"));
  const owner = await asTestOwner(t, { email: "owner@example.com", emailVerified: true, tokenIdentifier: "owner" });
  const ids = await t.run(async (ctx) => {
    const branchId = await seedTestBranch(ctx);
    const all = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
    const grant = (await ctx.db.query("staffGrants").withIndex("by_email", (q) => q.eq("email", "owner@example.com")).unique())!;
    await ctx.db.insert("stockGrants", { staffGrantId: grant._id, branchId, roles: all, revision: 1, changedBy: "seed", changedAt: 1 });
    await addCountStaff(ctx, { email: "ploy@example.com", tokenIdentifier: "lead", role: "manager", branchIds: [branchId], roles: { ...emptyStockRoles, lead: true, receiver: true } });
    await addCountStaff(ctx, { email: "nok@example.com", tokenIdentifier: "receiver", role: "cashier", branchIds: [branchId], roles: { receiver: true } });
    await ctx.db.insert("stockBranchPolicies", { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: "seed", changedAt: 1 });
    const categoryId = await ctx.db.insert("productCategories", { name: "Shop", sort: 0 });
    const productId = await ctx.db.insert("products", { categoryId, name: "Sun care", status: "active", vatProfile: "standard", options: [], minPrice: 1000, maxPrice: 1000, variantCount: 3, sort: 0, revision: 0 });
    const variant = (label: string) => ctx.db.insert("productVariants", {
      productId, optionValueIds: [], label, productName: "Sun care", productStatus: "active", price: 1000, status: "active", revision: 0,
    });
    return { branchId, sunscreen: await variant("Sunscreen"), gel: await variant("Gel"), serum: await variant("Serum") };
  });
  const { branchId } = ids;
  const as = (email: string, tokenIdentifier: string) => t.withIdentity({ email, emailVerified: true, tokenIdentifier });
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  let keys = 0;
  if (method) {
    const view = await owner.query(api.commerce.stockValuation.overview, { branchId });
    if (!view.canRead) throw new Error("The owner reads costs");
    await owner.mutation(api.commerce.stockValuation.start, { method, reason: "Accountant confirmed", settingsRevision: view.settingsRevision, key: "start" });
    await settle();
  }
  const receive = async (variantId: Id<"productVariants">, accepted: number, unitCost: number) => {
    await owner.mutation(api.commerce.purchasing.receiveWithoutOrder, { branchId, reason: "Delivery", lines: [{ variantId, accepted, unitCost }], operationKey: `receive-${++keys}` });
    await settle();
  };
  const level = (variantId: Id<"productVariants">) => t.run((ctx) => ctx.db.query("stockLevels")
    .withIndex("by_variantId_and_branchId", (q) => q.eq("variantId", variantId).eq("branchId", branchId)).unique());
  const post = async (kind: "opening" | "adjust" | "count", lines: { variantId: Id<"productVariants">; quantity: number }[], reasonCode?: string) =>
    owner.mutation(stock.postOperation, {
      branchId, kind, operationKey: `post-${++keys}`, reasonCode,
      lines: await Promise.all(lines.map(async (line) => ({ ...line, expectedRevision: (await level(line.variantId))?.revision ?? 0 }))),
    });
  const move = (variantId: Id<"productVariants">, delta: number, kind: StockMovementInput["kind"], extra: Partial<StockMovementInput> = {}) =>
    t.run((ctx) => writeStockMovement(ctx, { branchId, variantId, delta, kind, actor: "till", sourceKey: `move-${++keys}`, ...extra }));
  const corrections = () => t.run((ctx) => ctx.db.query("stockMovements")
    .withIndex("by_branch_and_kind_and_date", (q) => q.eq("branchId", branchId).eq("kind", "correction")).collect());
  const reports = () => t.run((ctx) => ctx.db.query("stockProblemReports").collect());
  const value = async () => (await owner.query(api.commerce.stockValuation.totalsPage, { branchId, paginationOpts: { numItems: 500, cursor: null } })).page[0].value;
  const losses = async () => {
    const result = await owner.query(api.commerce.stockMargins.losses, { branchId, month: resortMonth(Date.now()) });
    if (!result.started) throw new Error("Valuation has not started");
    return result;
  };
  type Client = Parameters<typeof createStockUndo>[0];
  const client = (who: { query: unknown; mutation: unknown } = as("ploy@example.com", "lead")) => who as Client;
  const undo = (target: PostedStockTarget, who = client()) => createStockUndo(who, branchId, target);
  return { t, owner, as, ...ids, settle, receive, level, post, move, corrections, reports, value, losses, client, undo };
}

const refusal = (code: string) => ({ data: expect.objectContaining({ code }) as unknown });

describe.each(methods)("undoing a write-off, %s", (method) => {
  it("puts back the units and their value, and Losses nets to zero through the Undone row", async () => {
    const f = await setup(method);
    await f.receive(f.sunscreen, 5, 10_000);
    await f.receive(f.sunscreen, 7, 13_000);
    const before = await f.value();
    const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -6 }], "damaged");
    await f.settle();
    const lost = before - await f.value();
    expect(lost).toBeGreaterThan(0);
    expect((await f.losses()).totals.net).toBe(lost);

    expect(await f.undo({ operationId })()).toEqual({ status: "undone" });
    await f.settle();
    expect((await f.level(f.sunscreen))?.onHand).toBe(12);
    expect(await f.value()).toBe(before);
    const report = await f.losses();
    expect(report.totals).toMatchObject({ net: 0, lostValue: lost, foundValue: lost });
    expect(report.rows.map((row) => [row.kind, row.reasonCode, row.net])).toEqual([["write_off", "damaged", lost], ["correction", "correction", -lost]]);
    // Linked to the write-off, which stays as it was posted.
    const operation = await f.owner.query(stock.getOperation, { branchId: f.branchId, operationId });
    expect(await f.corrections()).toMatchObject([{ delta: 6, originalMovementId: operation.lines[0].movementId, reason: "Undone right after posting", actorLabel: "ploy@example.com" }]);
    expect((await f.owner.query(stock.getMovement, { branchId: f.branchId, movementId: operation.lines[0].movementId })).delta).toBe(-6);
  }, 60_000);

  it("posts the same Losses and value as the correction form does today", async () => {
    const results = await Promise.all((["undo", "form"] as const).map(async (how) => {
      const f = await setup(method);
      await f.receive(f.sunscreen, 5, 10_000);
      await f.receive(f.sunscreen, 7, 13_000);
      const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -6 }], "damaged");
      if (how === "undo") await f.undo({ operationId })();
      else {
        const { lines } = await f.owner.query(stock.getOperation, { branchId: f.branchId, operationId });
        await f.owner.mutation(stock.postCorrection, {
          branchId: f.branchId, movementId: lines[0].movementId, quantity: 6, operationKey: "form", expectedRevision: (await f.level(f.sunscreen))!.revision, reason: "Duplicate entry",
        });
      }
      await f.settle();
      const { rows, totals } = await f.losses();
      return { rows: rows.map(row => ({ ...row, branchId: undefined })), totals, value: await f.value() };
    }));
    expect(results[0]).toEqual(results[1]);
  }, 60_000);
});

describe("undoing a write-off from one lot", () => {
  it("puts the units back into the same lot, from the movement alone", async () => {
    const f = await setup();
    await f.t.run((ctx) => ctx.db.insert("stockTracking", { variantId: f.gel, enabledBy: "seed", enabledAt: 1 }));
    await f.move(f.gel, 4, "direct_receipt", { lotReceipt: { code: "L-1", expiresAt: Date.now() + 10 * DAY } });
    await f.move(f.gel, 6, "direct_receipt", { lotReceipt: { code: "L-2", expiresAt: Date.now() + 90 * DAY } });
    const lots = () => f.t.run(async (ctx) => Object.fromEntries(await Promise.all((await ctx.db.query("stockLotBalances").collect())
      .map(async (row) => [(await ctx.db.get(row.lotId))!.code, row.onHand] as const))));
    const lotId = await f.t.run(async (ctx) => (await ctx.db.query("stockLots").withIndex("by_variantId_and_code", (q) => q.eq("variantId", f.gel).eq("code", "L-2")).unique())!._id);
    // Posted as the expired lots review does, with no operation behind it.
    const { movementId } = await f.move(f.gel, -2, "write_off", { reasonCode: "damaged", lotAllocations: [{ lotId, quantity: 2 }] });
    expect(await lots()).toEqual({ "L-1": 4, "L-2": 4 });

    expect(await f.undo({ movementId })()).toEqual({ status: "undone" });
    expect(await lots()).toEqual({ "L-1": 4, "L-2": 6 });
    expect((await f.level(f.gel))?.onHand).toBe(10);
  });

  it("asks for the correction form when the lot itself is short, though the item is not", async () => {
    const f = await setup();
    await f.t.run((ctx) => ctx.db.insert("stockTracking", { variantId: f.gel, enabledBy: "seed", enabledAt: 1 }));
    await f.move(f.gel, 5, "direct_receipt", { lotReceipt: { code: "L-1", expiresAt: Date.now() + 90 * DAY } });
    const { movementId } = await f.move(f.gel, 3, "adjust", { reasonCode: "found", lotReceipt: { code: "L-2", expiresAt: Date.now() + 10 * DAY } });
    await f.move(f.gel, -2, "sale");
    expect(await f.undo({ movementId })()).toEqual({ status: "needsCorrection", movementId });
    expect(await f.corrections()).toEqual([]);
    expect(await f.reports()).toEqual([]);
  });
});

it("posts one correction for a double tap, and for a tap after it finished", async () => {
  const f = await setup();
  await f.move(f.sunscreen, 12, "direct_receipt");
  const undo = f.undo({ operationId: await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }], "lost") });
  expect(await Promise.all([undo(), undo()])).toEqual([{ status: "undone" }, { status: "undone" }]);
  expect(await undo()).toEqual({ status: "undone" });
  expect(await f.corrections()).toHaveLength(1);
  expect((await f.level(f.sunscreen))?.onHand).toBe(12);
});

it("posts nothing and opens no report when the reversal would go below zero", async () => {
  const f = await setup();
  const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: 5 }], "found");
  await f.move(f.sunscreen, -3, "sale");
  const [{ movementId }] = (await f.owner.query(stock.getOperation, { branchId: f.branchId, operationId })).lines;
  expect(await f.undo({ operationId })()).toEqual({ status: "needsCorrection", movementId });
  expect((await f.level(f.sunscreen))?.onHand).toBe(2);
  expect(await f.corrections()).toEqual([]);
  expect(await f.reports()).toEqual([]);
});

it("refuses someone who doesn't lead stock at the branch", async () => {
  const f = await setup();
  await f.move(f.sunscreen, 12, "direct_receipt");
  const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }], "lost");
  await expect(f.undo({ operationId }, f.client(f.as("nok@example.com", "receiver")))()).rejects.toMatchObject(refusal("STOCK_FORBIDDEN"));
  expect(await f.corrections()).toEqual([]);
});

it("posts nothing when any of it was corrected already", async () => {
  const f = await setup();
  await f.move(f.sunscreen, 12, "direct_receipt");
  const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -3 }], "lost");
  const [{ movementId }] = (await f.owner.query(stock.getOperation, { branchId: f.branchId, operationId })).lines;
  await f.owner.mutation(stock.postCorrection, {
    branchId: f.branchId, movementId, quantity: 1, operationKey: "other-lead", expectedRevision: (await f.level(f.sunscreen))!.revision, reason: "One turned up",
  });
  expect(await f.undo({ operationId })()).toEqual({ status: "alreadyCorrected" });
  expect(await f.corrections()).toHaveLength(1);
});

it("undoes neither several lines nor a count", async () => {
  const f = await setup();
  await f.move(f.sunscreen, 12, "direct_receipt");
  await f.move(f.serum, 12, "direct_receipt");
  const both = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }, { variantId: f.serum, quantity: -1 }], "lost");
  expect(await f.undo({ operationId: both })()).toEqual({ status: "notUndoable" });
  expect(await f.undo({ operationId: await f.post("count", [{ variantId: f.sunscreen, quantity: 11 }]) })()).toEqual({ status: "notUndoable" });
  expect(await f.corrections()).toEqual([]);
});

it("refuses opening stock: once corrected, the item can never be opened again", async () => {
  const f = await setup();
  const operationId = await f.post("opening", [{ variantId: f.sunscreen, quantity: 8 }]);
  expect(await f.undo({ operationId })()).toEqual({ status: "notUndoable" });
  expect((await f.level(f.sunscreen))?.onHand).toBe(8);

  // Why: the correction path does take it, and leaves a balance of 0 that blocks opening stock for good.
  const [{ movementId }] = (await f.owner.query(stock.getOperation, { branchId: f.branchId, operationId })).lines;
  await f.owner.mutation(stock.postCorrection, { branchId: f.branchId, movementId, quantity: 8, operationKey: "form", expectedRevision: 1, reason: "Typed wrong" });
  expect((await f.level(f.sunscreen))?.onHand).toBe(0);
  await expect(f.post("opening", [{ variantId: f.sunscreen, quantity: 6 }])).rejects.toMatchObject(refusal("INVALID_OPENING_STOCK"));
});

describe("when stock or the connection changes in between", () => {
  /** The lead's client, with `before` run ahead of each correction it sends. */
  function interrupted(f: Awaited<ReturnType<typeof setup>>, before: (sent: number) => Promise<unknown>, after?: (sent: number) => void) {
    const lead = f.as("ploy@example.com", "lead");
    const sent: { operationKey: string; expectedRevision: number }[] = [];
    const client = f.client({
      query: lead.query,
      mutation: async (ref: typeof stock.postCorrection, args: Parameters<typeof lead.mutation<typeof stock.postCorrection>>[1]) => {
        sent.push(args as never);
        await before(sent.length);
        const result = await lead.mutation(ref, args);
        after?.(sent.length);
        return result;
      },
    });
    return { client, sent };
  }

  it("reads the new revision once and posts under the same key", async () => {
    const f = await setup();
    await f.move(f.sunscreen, 12, "direct_receipt");
    const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }], "lost");
    const { client, sent } = interrupted(f, async (n) => n === 1 && f.move(f.sunscreen, -2, "sale"));
    expect(await f.undo({ operationId }, client)()).toEqual({ status: "undone" });
    expect(sent).toHaveLength(2);
    expect(sent[1].operationKey).toBe(sent[0].operationKey);
    expect(sent[1].expectedRevision).toBeGreaterThan(sent[0].expectedRevision);
    expect((await f.level(f.sunscreen))?.onHand).toBe(10);
  });

  it("doesn't retry once the reversal would go below zero", async () => {
    const f = await setup();
    const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: 5 }], "found");
    const { client, sent } = interrupted(f, async () => f.move(f.sunscreen, -4, "sale"));
    expect(await f.undo({ operationId }, client)()).toMatchObject({ status: "needsCorrection" });
    expect(sent).toHaveLength(1);
    expect(await f.reports()).toEqual([]);
  });

  it("gives up after the second change, and a later tap still posts only once", async () => {
    const f = await setup();
    await f.move(f.sunscreen, 12, "direct_receipt");
    const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }], "lost");
    const { client, sent } = interrupted(f, async (n) => n <= 2 && f.move(f.sunscreen, -1, "sale"));
    const undo = f.undo({ operationId }, client);
    await expect(undo()).rejects.toMatchObject(refusal("STALE_STOCK_BALANCE"));
    expect(sent).toHaveLength(2);
    expect(await f.corrections()).toEqual([]);
    expect(await undo()).toEqual({ status: "undone" });
    expect(await f.corrections()).toHaveLength(1);
  });

  it("sends the same correction again when its answer was lost, even after stock moved", async () => {
    const f = await setup();
    await f.move(f.sunscreen, 12, "direct_receipt");
    const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }], "lost");
    const { client, sent } = interrupted(f, async (n) => n === 2 && f.move(f.sunscreen, -2, "sale"), (n) => { if (n === 1) throw new Error("Connection lost"); });
    const undo = f.undo({ operationId }, client);
    await expect(undo()).rejects.toThrow("Connection lost");
    expect(await undo()).toEqual({ status: "undone" });
    expect(sent[1]).toEqual(sent[0]);
    expect(await f.corrections()).toHaveLength(1);
    expect((await f.level(f.sunscreen))?.onHand).toBe(10);
  });

  it("reviews again when the lost correction never reached the server and stock moved", async () => {
    const f = await setup();
    await f.move(f.sunscreen, 12, "direct_receipt");
    const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }], "lost");
    const { client } = interrupted(f, async (n) => {
      if (n === 1) throw new Error("Connection lost");
      if (n === 2) await f.move(f.sunscreen, -2, "sale");
    });
    const undo = f.undo({ operationId }, client);
    await expect(undo()).rejects.toThrow("Connection lost");
    expect(await undo()).toEqual({ status: "undone" });
    expect(await f.corrections()).toHaveLength(1);
  });
});

it("keeps the error a ConvexError, so the toast can word it", async () => {
  const f = await setup();
  await f.move(f.sunscreen, 12, "direct_receipt");
  const operationId = await f.post("adjust", [{ variantId: f.sunscreen, quantity: -1 }], "lost");
  await expect(f.undo({ operationId }, f.client(f.as("nok@example.com", "receiver")))()).rejects.toBeInstanceOf(ConvexError);
});
