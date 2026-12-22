// @vitest-environment happy-dom
import { convexTest } from "convex-test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { ReceiveDeliverySheet } from "@/components/stock/ReceiveDeliverySheet";
import schema from "../../convex/schema";
import { seedTestBranch } from "../../convex/testing/staff.test-support";
import commerce from "../../messages/commerce/en.json";

// The receive sheet against the real server functions: whatever a control does after a lost answer, the goods of one
// delivery go into stock once.
const net = vi.hoisted(() => ({
  send: (() => Promise.reject(new Error("no server"))) as (name: string, args: unknown) => Promise<unknown>,
  read: (() => undefined) as (name: string) => unknown,
}));

vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: () => Promise.resolve([]) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : net.read(getFunctionName(ref))),
  useQueries: () => ({}),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: (ref: FunctionReference<"mutation">) => (args: unknown) => net.send(getFunctionName(ref), args),
}));
vi.mock("@/platform/navigation", () => ({
  useSelectedLayoutSegment: () => "purchasing",
  usePathname: () => "/admin/stock/purchasing",
  useSearchParams: () => new URLSearchParams(),
  usePageSearchParams: () => new URLSearchParams(),
  useSettledEntry: () => 0,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), latestLocation: () => ({ pathname: "/admin/stock/purchasing", search: "" }) }),
}));

const modules = import.meta.glob("/convex/**/*.ts");
const p = api.commerce.purchasing;
const warnings = commerce.Commerce.stock.balances.adjust;
let keySeq = 0;
const key = () => `review-op-${++keySeq}`;

async function server() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const branchId = await seedTestBranch(ctx);
    const now = Date.now();
    for (const name of ["ann", "ben"]) {
      const staffGrantId = await ctx.db.insert("staffGrants", {
        email: `${name}@example.com`, role: "manager", tokenIdentifier: name, branchIds: [branchId], createdAt: now, updatedAt: now, updatedByEmail: "owner@example.com",
      });
      await ctx.db.insert("stockGrants", { staffGrantId, branchId, roles: { requester: true, approver: true, buyer: true, receiver: true, lead: true }, revision: 1, changedBy: "owner", changedAt: now });
    }
    await ctx.db.insert("stockBranchPolicies", { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: "owner", changedAt: now });
    const categoryId = await ctx.db.insert("productCategories", { name: "Shop", sort: 1 });
    const productId = await ctx.db.insert("products", { categoryId, name: "Sunscreen", status: "active", vatProfile: "standard", options: [], minPrice: 100, maxPrice: 100, variantCount: 2, sort: 1, revision: 1 } as never);
    const variant = (label: string, sku: string) => ctx.db.insert("productVariants", { productId, optionValueIds: [], label, sku, price: 100, status: "active", revision: 1, productName: "Sunscreen", productStatus: "active" });
    return { branchId, small: await variant("50 ml", "SUN-50"), large: await variant("100 ml", "SUN-100") };
  });
  const as = (name: string) => t.withIdentity({ email: `${name}@example.com`, emailVerified: true, tokenIdentifier: name });
  const ann = as("ann"), ben = as("ben");
  const onHand = (variantId: Id<"productVariants">) => t.run(async (ctx) =>
    (await ctx.db.query("stockLevels").withIndex("by_variantId_and_branchId", (q) => q.eq("variantId", variantId).eq("branchId", ids.branchId)).unique())?.onHand ?? 0);
  const stock = async () => ({
    movements: await t.run(async (ctx) => (await ctx.db.query("stockMovements").collect()).length),
    small: await onHand(ids.small),
    large: await onHand(ids.large),
  });
  /** An issued order: 20 of the small one and 24 of the large one. */
  async function order() {
    const supplierId = (await ann.mutation(p.addSupplier, { branchId: ids.branchId, name: "Coastal Supply", phone: "0800", operationKey: key() })).id as Id<"suppliers">;
    const draft = await ann.mutation(p.saveOrder, {
      branchId: ids.branchId, supplierId, lines: [{ variantId: ids.small, quantity: 20, unitCost: 5_000 }, { variantId: ids.large, quantity: 24, unitCost: 5_000 }], operationKey: key(),
    });
    const orderId = draft.id as Id<"purchaseOrders">;
    await ann.mutation(p.issuePurchaseOrder, { orderId, expectedRevision: draft.revision!, operationKey: key() });
    const detail = await ann.query(p.order, { orderId });
    const line = (variantId: Id<"productVariants">) => detail.lines.find((row) => row.variantId === variantId)!._id;
    return { orderId, smallLine: line(ids.small), largeLine: line(ids.large) };
  }
  /** Someone else receives some units of one line. */
  async function colleagueReceives(orderId: Id<"purchaseOrders">, orderLineId: Id<"purchaseOrderLines">, accepted: number) {
    const detail = await ben.query(p.order, { orderId });
    await ben.mutation(p.receivePurchaseOrder, { orderId, expectedIssuedRevision: detail.order.issuedRevision, lines: [{ orderLineId, accepted }], operationKey: key() });
  }
  return { t, ...ids, ann, ben, stock, order, colleagueReceives };
}

const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)!;
const lost = () => new Error("Connection lost while action was in flight");

describe("a receive sheet with an unanswered post", () => {
  let root: Root;
  let api_: Awaited<ReturnType<typeof server>>;
  /** What the next posts meet: the server and its answer, the server but no answer, or nothing at all. */
  let line: "answered" | "answer lost" | "never arrived" | "maintenance";
  let calls: Promise<unknown>[];
  let sent: { operationKey: string }[];
  let screen: unknown;
  const onPosted = vi.fn();

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    api_ = await server();
    line = "answered";
    calls = [];
    sent = [];
    screen = undefined;
    onPosted.mockReset();
    net.read = (name) => name === getFunctionName(p.order) ? screen : name === getFunctionName(api.commerce.stockExpansion.trackedItems) ? [] : undefined;
    net.send = (name, args) => {
      sent.push(args as { operationKey: string });
      const how = line;
      const call = (async () => {
        if (how === "never arrived") throw lost();
        if (how === "maintenance") throw new ConvexError({ code: "MAINTENANCE", message: "Down for maintenance." });
        const ref = name === getFunctionName(p.receivePurchaseOrder) ? p.receivePurchaseOrder : p.receiveWithoutOrder;
        const result = await api_.ann.mutation(ref, args as never);
        if (how === "answer lost") throw lost();
        return result;
      })();
      calls.push(call);
      return call;
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  /** Runs a tap and every post it starts, to the end. */
  async function press(tap: () => void) {
    await act(async () => tap());
    for (let seen = -1; seen !== calls.length;) {
      seen = calls.length;
      await act(async () => {
        await Promise.allSettled(calls);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
  }
  const submit = () => press(() => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  const type = (selector: string, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(selector), value);
    input(selector).dispatchEvent(new Event("input", { bubbles: true }));
  });
  const intl = { locale: "en", messages: commerce, children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;
  const element = (props: Partial<import("react").ComponentProps<typeof ReceiveDeliverySheet>>) => createElement(IntlProvider, intl, createElement(ConfirmProvider, null,
    createElement(ReceiveDeliverySheet, { branchId: api_.branchId, branchName: "Koh Samui", allowDirectReceipt: true, onClose: vi.fn(), onPosted, ...props })));

  /** The sheet opened from the order, 10 of the small one and all 24 of the large one typed in. */
  async function orderSheet() {
    const order = await api_.order();
    const mount = async () => {
      screen = await api_.ann.query(p.order, { orderId: order.orderId });
      await act(async () => root.render(element({ initialOrderId: order.orderId })));
    };
    await mount();
    await type(`#po-acc-${order.smallLine}`, "10");
    expect(input(`#po-acc-${order.largeLine}`).value).toBe("24");
    return { ...order, refresh: mount };
  }
  const once = { movements: 2, small: 10, large: 24 };
  function expectFinished() {
    expect(onPosted).toHaveBeenCalledTimes(1);
    expect(sent.every((args) => args.operationKey === sent[0]!.operationKey)).toBe(true);
    for (const args of sent) expect(args).toEqual(sent[0]);
  }

  it("Review updated order finishes a receipt that had posted", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    expect(await api_.stock()).toEqual(once);
    await sheet.refresh();
    line = "answered";
    await press(() => button("Review updated order").click());
    // Whatever is on the sheet now, posting again must add nothing.
    await submit();
    expect(await api_.stock()).toEqual(once);
    expectFinished();
  });

  it("Review updated order posts a receipt that never arrived, as it was sent", async () => {
    const sheet = await orderSheet();
    line = "never arrived";
    await submit();
    // The order moved for another reason: the screen is stale without this receipt.
    await api_.colleagueReceives(sheet.orderId, sheet.smallLine, 1);
    await sheet.refresh();
    line = "answered";
    await press(() => button("Review updated order").click());
    expectFinished();
    expect(await api_.stock()).toEqual({ movements: 3, small: 11, large: 24 });
  });

  it("Review updated order loads the order once the server refused the receipt for good", async () => {
    const sheet = await orderSheet();
    line = "never arrived";
    await submit();
    await api_.colleagueReceives(sheet.orderId, sheet.largeLine, 24);
    await sheet.refresh();
    line = "answered";
    await press(() => button("Review updated order").click());
    expect(onPosted).not.toHaveBeenCalled();
    expect(input(`#po-acc-${sheet.largeLine}`).value).toBe("");
    expect(input(`#po-acc-${sheet.smallLine}`).value).toBe("10");
    expect(text()).not.toContain(warnings.unanswered);
    expect(text()).not.toContain(warnings.inDoubt);
    await submit();
    expect(sent.at(-1)!.operationKey).not.toBe(sent[0]!.operationKey);
    expect(await api_.stock()).toEqual(once);
  });

  it("Review updated order finishes the first receipt after someone else received more", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    await api_.colleagueReceives(sheet.orderId, sheet.smallLine, 4);
    await sheet.refresh();
    line = "answered";
    await press(() => button("Review updated order").click());
    expectFinished();
    expect(await api_.stock()).toEqual({ movements: 3, small: 14, large: 24 });
  });

  it("Review updated order stays where it is while there is still no answer", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    await sheet.refresh();
    line = "never arrived";
    await press(() => button("Review updated order").click());
    expect(input(`#po-acc-${sheet.largeLine}`).value).toBe("24");
    expect(text()).toContain(warnings.unanswered);
    expect(button("Review updated order")).toBeTruthy();
    line = "answered";
    await press(() => button("Review updated order").click());
    expectFinished();
    expect(await api_.stock()).toEqual(once);
  });

  it("Review updated order sends the original, not what was typed since", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    await type("#recv-del-ref", "DN-7");
    await sheet.refresh();
    line = "answered";
    await press(() => button("Review updated order").click());
    expectFinished();
    expect(await api_.stock()).toEqual(once);
  });

  // Maintenance turns a resend away before the server looks for its key, so it says nothing about the first try.
  it("keeps the key when the resend never got as far as the receipt", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    await sheet.refresh();
    line = "maintenance";
    await press(() => button("Review updated order").click());
    expect(text()).toContain(warnings.unanswered);
    line = "answered";
    await press(() => button("Review updated order").click());
    expectFinished();
    expect(await api_.stock()).toEqual(once);
  });

  // The other controls that rewrite the entry by themselves, tapped before the screen has caught up.
  for (const label of ["Receive all remaining", "Clear all"]) {
    it(`${label} first settles the unanswered receipt`, async () => {
      await orderSheet();
      line = "answer lost";
      await submit();
      line = "answered";
      await press(() => button(label).click());
      expectFinished();
      expect(await api_.stock()).toEqual(once);
    });

    it(`${label} waits while there is no answer`, async () => {
      const sheet = await orderSheet();
      line = "never arrived";
      await submit();
      await press(() => button(label).click());
      expect(input(`#po-acc-${sheet.smallLine}`).value).toBe("10");
      line = "answered";
      await submit();
      expectFinished();
      expect(await api_.stock()).toEqual(once);
    });
  }

  it("switching a direct receipt to an open order first settles it", async () => {
    await act(async () => root.render(element({
      initialMode: "direct",
      initialLines: [{ variantId: api_.small, productName: "Sunscreen", variantLabel: "50 ml", sku: "SUN-50", quantityText: "6", unitCostText: "" } as never],
    })));
    await type("#direct-recv-reason", "Market run");
    line = "answer lost";
    await submit();
    line = "answered";
    await press(() => input('input[name="receive-mode"][value="po"]').click());
    expectFinished();
    expect(await api_.stock()).toEqual({ movements: 1, small: 6, large: 0 });
  });
});
