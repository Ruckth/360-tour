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

// The receive sheet against the real server functions. After a post with no answer, a control that rewrites the sheet
// sends nothing and changes nothing: only Post, or the button that says it sends the same delivery, posts. The goods of
// one delivery go into stock once.
const net = vi.hoisted(() => ({
  send: (() => Promise.reject(new Error("no server"))) as (name: string, args: unknown) => Promise<unknown>,
  read: (() => undefined) as (name: string) => unknown,
  /** The open orders the sheet lists, and the ones it finds for a direct receipt's items. */
  openOrders: [] as unknown[],
  matches: [] as unknown[],
}));

vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: () => Promise.resolve([]) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : net.read(getFunctionName(ref))),
  useQueries: (queries: Record<string, unknown>) => Object.fromEntries(Object.keys(queries).map((key) => [key, { page: net.matches }])),
  usePaginatedQuery: (ref: FunctionReference<"query">) => ({ results: getFunctionName(ref) === "commerce/purchasing:orders" ? net.openOrders : [], status: "Exhausted", loadMore: vi.fn() }),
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
const words = commerce.Commerce.stock.purchasing.receive;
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
  async function order(supplier = "Coastal Supply") {
    const supplierId = (await ann.mutation(p.addSupplier, { branchId: ids.branchId, name: supplier, phone: "0800", confirmSimilar: true, operationKey: key() })).id as Id<"suppliers">;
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
const sendSame = () => [...document.querySelectorAll("button")].find((node) => node.textContent?.startsWith(words.sendSame));
const sendSameText = (quantity: string) => words.sendSameQuantity.replace("{quantity}", quantity);
const mode = (value: "po" | "direct") => input(`input[name="receive-mode"][value="${value}"]`);
/** A button whose text has this in it: an order in the list, or "Receive against …". */
const containing = (part: string) => [...document.querySelectorAll("button")].find((node) => node.textContent?.includes(part))!;

describe("a receive sheet with an unanswered post", () => {
  let root: Root;
  let api_: Awaited<ReturnType<typeof server>>;
  /** What the next posts meet: the server and its answer, the server but no answer, or nothing at all. */
  let line: "answered" | "answer lost" | "never arrived" | "maintenance";
  let calls: Promise<unknown>[];
  /** While set, posts wait here before they reach anything. */
  let gate: Promise<void> | null;
  let sent: { operationKey: string }[];
  let screen: unknown;
  const onPosted = vi.fn();

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    api_ = await server();
    line = "answered";
    calls = [];
    gate = null;
    net.openOrders = [];
    net.matches = [];
    sent = [];
    screen = undefined;
    onPosted.mockReset();
    net.read = (name) => name === getFunctionName(p.order) ? screen : name === getFunctionName(api.commerce.stockExpansion.trackedItems) ? [] : undefined;
    net.send = (name, args) => {
      sent.push(args as { operationKey: string });
      const how = line;
      const call = (async () => {
        await gate;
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
  const nothing = { movements: 0, small: 0, large: 0 };
  function expectFinished() {
    expect(onPosted).toHaveBeenCalledTimes(1);
    expect(sent.every((args) => args.operationKey === sent[0]!.operationKey)).toBe(true);
    for (const args of sent) expect(args).toEqual(sent[0]);
  }
  const tap = (node: () => HTMLElement) => press(() => node().click());
  const sendAgain = () => tap(() => sendSame()!);

  /** The sheet opened from Purchasing, with an order picked from its list and 10 and 24 typed in. */
  async function pickedSheet() {
    const order = await api_.order();
    const other = await api_.order("Northern Glass Works");
    const row = async (orderId: Id<"purchaseOrders">) => {
      const { order: found } = await api_.ann.query(p.order, { orderId });
      return { _id: orderId, reference: found.reference, supplier: { name: "Coastal Supply" }, dueUnits: 44, selfReceiptBlocked: false };
    };
    net.openOrders = [await row(order.orderId), await row(other.orderId)];
    await act(async () => root.render(element({})));
    screen = await api_.ann.query(p.order, { orderId: order.orderId });
    await tap(() => containing((net.openOrders[0] as { reference: string }).reference));
    await type(`#po-acc-${order.smallLine}`, "10");
    await type(`#po-acc-${order.largeLine}`, "24");
    return { ...order, otherReference: (net.openOrders[1] as { reference: string }).reference };
  }
  /** A delivery without an order: 6 of the small one. */
  async function directSheet() {
    await act(async () => root.render(element({
      initialMode: "direct",
      initialLines: [{ variantId: api_.small, productName: "Sunscreen", variantLabel: "50 ml", sku: "SUN-50", quantityText: "6", unitCostText: "" } as never],
    })));
    await type("#direct-recv-reason", "Market run");
  }

  /** What a control's case leaves to check: the tap, that the sheet is as it was, and the stock each way. */
  type Case = { control: () => HTMLElement; unchanged: () => void; quantity: string; without: typeof nothing; posted: typeof nothing };
  const typed = (lines: { smallLine: string; largeLine: string }) => () => {
    expect(input(`#po-acc-${lines.smallLine}`).value).toBe("10");
    expect(input(`#po-acc-${lines.largeLine}`).value).toBe("24");
  };
  const direct = () => {
    expect(input(`#direct-line-qty-${api_.small}`).value).toBe("6");
    expect(mode("direct").checked).toBe(true);
  };
  const directStock = { movements: 1, small: 6, large: 0 };

  /** Each control that rewrites the sheet, on a sheet whose post got no answer. */
  const controls: Record<string, (how: typeof line) => Promise<Case>> = {
    ...Object.fromEntries(["Receive all remaining", "Clear all"].map((label) => [label, async (how: typeof line) => {
      const sheet = await orderSheet();
      line = how;
      await submit();
      return { control: () => button(label), unchanged: typed(sheet), quantity: "34 units", without: nothing, posted: once };
    }])),
    "Review updated order": async (how) => {
      const sheet = await orderSheet();
      line = how;
      await submit();
      // A receipt that never arrived leaves the order as it was: a colleague's moves it.
      const moved = how === "never arrived";
      if (moved) await api_.colleagueReceives(sheet.orderId, sheet.smallLine, 1);
      await sheet.refresh();
      return {
        control: () => button("Review updated order"), unchanged: typed(sheet), quantity: "34 units",
        without: { movements: 1, small: 1, large: 0 }, posted: moved ? { movements: 3, small: 11, large: 24 } : once,
      };
    },
    "another order in the list": async (how) => {
      const sheet = await pickedSheet();
      line = how;
      await submit();
      return { control: () => containing(sheet.otherReference), unchanged: typed(sheet), quantity: "34 units", without: nothing, posted: once };
    },
    "Receive without PO": async (how) => {
      const sheet = await pickedSheet();
      line = how;
      await submit();
      const unchanged = () => {
        typed(sheet)();
        expect(mode("po").checked).toBe(true);
      };
      return { control: () => mode("direct"), unchanged, quantity: "34 units", without: nothing, posted: once };
    },
    "Receive against an open order (the path)": async (how) => {
      await directSheet();
      line = how;
      await submit();
      return { control: () => mode("po"), unchanged: direct, quantity: "6 units", without: nothing, posted: directStock };
    },
    "Receive against a matching order": async (how) => {
      const { orderId } = await api_.order();
      net.matches = [{ _id: orderId, reference: "PO-MATCH", supplier: { name: "Coastal Supply" }, dueUnits: 20 }];
      await directSheet();
      await act(async () => input("#recv-bypass-open-orders").click());
      line = how;
      await submit();
      return { control: () => containing("PO-MATCH"), unchanged: direct, quantity: "6 units", without: nothing, posted: directStock };
    },
  };

  describe.each(Object.keys(controls))("%s, tapped while a receipt has no answer", (name) => {
    it("posts nothing and leaves the sheet, when the request never arrived", async () => {
      const at = await controls[name]!("never arrived");
      line = "answered";
      await tap(at.control);
      expect(sent).toHaveLength(1);
      expect(await api_.stock()).toEqual(at.without);
      expect(onPosted).not.toHaveBeenCalled();
      at.unchanged();
      expect(text()).toContain(warnings.unanswered);
      expect(sendSame()!.textContent).toBe(sendSameText(at.quantity));
      expect(document.activeElement).toBe(sendSame());
      await sendAgain();
      expectFinished();
      expect(await api_.stock()).toEqual(at.posted);
    });

    it("posts nothing and leaves the sheet, when the receipt had arrived", async () => {
      const at = await controls[name]!("answer lost");
      const stock = await api_.stock();
      line = "answered";
      await tap(at.control);
      expect(sent).toHaveLength(1);
      expect(await api_.stock()).toEqual(stock);
      at.unchanged();
      await sendAgain();
      expectFinished();
      expect(await api_.stock()).toEqual(stock);
    });
  });

  it("has no resend button until a control is held back", async () => {
    await orderSheet();
    line = "never arrived";
    await submit();
    expect(text()).toContain(warnings.unanswered);
    expect(sendSame()).toBeUndefined();
  });

  it("sends the original, not what was typed since, and says how much that is", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    await type(`#po-acc-${sheet.smallLine}`, "12");
    await type("#recv-del-ref", "DN-7");
    line = "answered";
    await tap(() => button("Clear all"));
    expect(sendSame()!.textContent).toBe(sendSameText("34 units"));
    await sendAgain();
    expectFinished();
    expect(await api_.stock()).toEqual(once);
  });

  it("leaves the warned way to post a corrected receipt as it was", async () => {
    const sheet = await orderSheet();
    line = "never arrived";
    await submit();
    await tap(() => button("Clear all"));
    await type(`#po-acc-${sheet.smallLine}`, "12");
    expect(text()).toContain(warnings.inDoubt);
    line = "answered";
    await submit();
    expect(sent.at(-1)!.operationKey).not.toBe(sent[0]!.operationKey);
    expect(await api_.stock()).toEqual({ movements: 2, small: 12, large: 24 });
  });

  it("keeps the button and the sheet after a second lost answer, and still posts once", async () => {
    const sheet = await orderSheet();
    line = "never arrived";
    await submit();
    await tap(() => button("Clear all"));
    line = "answer lost";
    await sendAgain();
    typed(sheet)();
    expect(text()).toContain(warnings.unanswered);
    await tap(() => button("Clear all"));
    expect(sent).toHaveLength(2);
    line = "answered";
    await sendAgain();
    expectFinished();
    expect(await api_.stock()).toEqual(once);
  });

  it("sends once for a double tap", async () => {
    await orderSheet();
    line = "never arrived";
    await submit();
    await tap(() => button("Clear all"));
    await tap(() => button("Clear all"));
    expect(sent).toHaveLength(1);
    line = "answered";
    let open = () => {};
    gate = new Promise((resolve) => { open = resolve; });
    await act(async () => sendSame()!.click());
    await act(async () => sendSame()!.click());
    open();
    await press(() => {});
    expect(sent).toHaveLength(2);
    expectFinished();
    expect(await api_.stock()).toEqual(once);
  });

  // Maintenance turns a resend away before the server looks for its key, so it says nothing about the first try.
  it("keeps the key when the resend never got as far as the receipt", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    await tap(() => button("Clear all"));
    line = "maintenance";
    await sendAgain();
    expect(text()).toContain("Down for maintenance.");
    expect(text()).toContain(warnings.unanswered);
    typed(sheet)();
    line = "answered";
    await sendAgain();
    expectFinished();
    expect(await api_.stock()).toEqual(once);
  });

  it("lets the sheet be rewritten once the server has refused the receipt for good", async () => {
    const sheet = await orderSheet();
    line = "never arrived";
    await submit();
    await api_.colleagueReceives(sheet.orderId, sheet.largeLine, 24);
    await sheet.refresh();
    line = "answered";
    await tap(() => button("Review updated order"));
    await sendAgain();
    expect(onPosted).not.toHaveBeenCalled();
    expect(sendSame()).toBeUndefined();
    expect(text()).not.toContain(warnings.unanswered);
    expect(text()).not.toContain(warnings.inDoubt);
    typed(sheet)();
    await tap(() => button("Review updated order"));
    expect(input(`#po-acc-${sheet.largeLine}`).value).toBe("");
    expect(input(`#po-acc-${sheet.smallLine}`).value).toBe("10");
    line = "never arrived";
    await submit();
    // A new receipt starts over: the button waits for a control to be held back again.
    expect(sendSame()).toBeUndefined();
    line = "answered";
    await submit();
    expect(sent.at(-1)!.operationKey).not.toBe(sent[0]!.operationKey);
    expect(await api_.stock()).toEqual(once);
  });

  it("finishes the first receipt after someone else received more, and posts nothing again from Review", async () => {
    const sheet = await orderSheet();
    line = "answer lost";
    await submit();
    await api_.colleagueReceives(sheet.orderId, sheet.smallLine, 4);
    await sheet.refresh();
    line = "answered";
    await tap(() => button("Review updated order"));
    await sendAgain();
    expectFinished();
    // Whatever is on the sheet now, posting again must add nothing.
    await submit();
    expectFinished();
    expect(await api_.stock()).toEqual({ movements: 3, small: 14, large: 24 });
  });

  describe.each([
    ["neither arrived", false, false],
    ["only the first arrived", true, false],
    ["only the second arrived", false, true],
    ["both arrived", true, true],
  ])("two receipts with no answer, %s", (_, first, second) => {
    it("offers no resend, and only the person's own Post taps reach stock", async () => {
      const sheet = await orderSheet();
      await type(`#po-acc-${sheet.largeLine}`, "10");
      line = first ? "answer lost" : "never arrived";
      await submit();
      await type(`#po-acc-${sheet.smallLine}`, "8");
      line = second ? "answer lost" : "never arrived";
      await submit();
      const small = (a: boolean, b: boolean) => (a ? 10 : 0) + (b ? 8 : 0);
      const large = (a: boolean, b: boolean) => (a ? 10 : 0) + (b ? 10 : 0);
      const taken = (a: boolean, b: boolean) => ({ movements: (a ? 2 : 0) + (b ? 2 : 0), small: small(a, b), large: large(a, b) });
      expect(await api_.stock()).toEqual(taken(first, second));
      // Said at once, before anything is tapped: Post would add this receipt to whatever the other one put in.
      expect(text()).toContain(words.severalUnanswered);
      expect(text()).not.toContain(warnings.unanswered);
      // The screen catches up with whatever arrived, so Review is there to tap.
      await sheet.refresh();
      line = "answered";
      const controls = ["Clear all", "Receive all remaining", ...(first || second ? ["Review updated order"] : [])];
      for (const label of controls) {
        await tap(() => button(label));
        expect(sendSame()).toBeUndefined();
        expect(text()).toContain(words.severalUnanswered);
        expect(text()).not.toContain(warnings.unanswered);
        expect(input(`#po-acc-${sheet.smallLine}`).value).toBe("8");
        expect(input(`#po-acc-${sheet.largeLine}`).value).toBe("10");
      }
      expect(sent).toHaveLength(2);
      expect(await api_.stock()).toEqual(taken(first, second));
      // Post sends what is on the sheet, under its own key.
      await submit();
      expect(sent).toHaveLength(3);
      expect(sent[2]).toEqual(sent[1]);
      expect(onPosted).toHaveBeenCalledTimes(1);
      expect(await api_.stock()).toEqual(taken(first, true));
    });
  });

  it("offers the resend again once the server has refused one of the two", async () => {
    const sheet = await orderSheet();
    await type(`#po-acc-${sheet.largeLine}`, "10");
    line = "never arrived";
    await submit();
    await type(`#po-acc-${sheet.smallLine}`, "8");
    await type(`#po-acc-${sheet.largeLine}`, "20");
    await submit();
    // Room for the first receipt's 10, not for the second's 20.
    await api_.colleagueReceives(sheet.orderId, sheet.largeLine, 10);
    line = "answered";
    await tap(() => button("Clear all"));
    expect(sendSame()).toBeUndefined();
    await submit();
    expect(onPosted).not.toHaveBeenCalled();
    expect(sendSame()!.textContent).toBe(sendSameText("20 units"));
    await sendAgain();
    expect(sent.at(-1)).toEqual(sent[0]);
    expect(onPosted).toHaveBeenCalledTimes(1);
    expect(await api_.stock()).toEqual({ movements: 3, small: 10, large: 20 });
  });
});
