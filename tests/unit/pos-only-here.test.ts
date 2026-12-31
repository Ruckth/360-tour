// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
import { writeStockMovement } from "../../convex/commerce/model";
import { seedTestBranch } from "../../convex/testing/staff.test-support";
import { act } from "../support/checkout-act";
import { withCommerceMessages } from "../support/commerce-intl";
import { FixtureProvider } from "../support/convex-client";
import { createPayDeskBackend } from "../support/paydesk-backend";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
let desk: Awaited<ReturnType<typeof createPayDeskBackend>>;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("checkout.deviceKey", "front-desk-ipad-0000000000000001");
  resetTillAdmission();
  resetTabKey();
  desk = await createPayDeskBackend();
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** A bill with two hats at a branch that has three, in this mode; `kit`: and a package with one more in it. */
async function bill(sellMode: "warn" | "block", kit = false) {
  const { branchId, variantId } = await desk.t.run(async (ctx) => {
    const branchId = await seedTestBranch(ctx);
    const categoryId = await ctx.db.insert("productCategories", { name: "Retail", sort: 0 });
    const productId = await ctx.db.insert("products", { categoryId, name: "Beach hat", status: "active", vatProfile: "standard", options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert("productVariants", { productId, label: "Natural", sku: "HAT-N", normalizedSku: "hat-n", productName: "Beach hat", productStatus: "active", searchText: "Beach hat", price: 30000, status: "active", optionValueIds: [], revision: 0 });
    const settings = (await ctx.db.query("commerceSettings").first())!;
    await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, products: "everyone" } });
    await writeStockMovement(ctx, { branchId, variantId, delta: 3, kind: "opening", actor: "seed", sourceKey: "opening" });
    await ctx.db.insert("stockBranchPolicies", { branchId, sellMode, blockUnlockedAt: 1, revision: 1, changedBy: "seed", changedAt: Date.now(), directOrder: false, directReceipt: false });
    return { branchId, variantId: variantId as Id<"productVariants"> };
  });
  const { orderId } = await desk.rawMutation(api.pos.retail.add, { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: "only-three-hats-on-shelf" });
  if (kit) await desk.t.run(async (ctx) => {
    const packageId = await ctx.db.insert("packages", { name: "Beach kit", status: "active", sort: 0, revision: 0 });
    const packageVersionId = await ctx.db.insert("packageVersions", { packageId, version: 1, name: "Beach kit", price: 45000, validityDays: 180, allowTransfer: false, estimatedSplit: [], contents: [{ kind: "product", contentKey: "hat", variantId, units: 1 }] });
    await ctx.db.patch(packageId, { currentVersionId: packageVersionId });
    await ctx.db.insert("orderLines", { orderId, kind: "package", name: "Beach kit", packageVersionId, qty: 1, unitPrice: 45000, catalogUnitPrice: 45000, currency: "THB", createdAt: Date.now() });
  });
  await desk.refresh();
  await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(ConfirmProvider, null,
    createElement(CheckoutView, { orderId, retail: true, onOrderChange: vi.fn(), onPaid: vi.fn() })))));
  await vi.waitFor(() => expect(more()).toBeTruthy(), { timeout: 20_000 });
}
const more = () => document.querySelector<HTMLButtonElement>('[aria-label="One more"]')!;
const tapMore = async (then: string) => {
  await act(async () => more().click());
  await vi.waitFor(() => expect(document.querySelector('[aria-label^="Quantity for"] output')?.textContent).toBe(then));
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
};

it("greys the plus at what the branch can sell, and says how many, where it blocks", async () => {
  await bill("block");
  expect(more().disabled).toBe(false);
  await tapMore("3");
  expect(more().disabled).toBe(true);
  expect(document.body.textContent).toContain("Only 3 here");
});

it("counts the products inside a package on the same bill", async () => {
  await bill("block", true);
  await vi.waitFor(() => expect(document.body.textContent).toContain("Only 2 here"));
  expect(more().disabled).toBe(true);
});

it("keeps selling past the shelf where it only warns", async () => {
  await bill("warn");
  await tapMore("3");
  await tapMore("4");
  expect(more().disabled).toBe(false);
  expect(document.body.textContent).not.toContain("Only 3 here");
});
