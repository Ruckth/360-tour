// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import { makeFunctionReference } from "convex/server";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AdminVouchersView } from "@/components/admin/AdminVouchersView";
import { act, track } from "../support/checkout-act";
import { withCommerceMessages } from "../support/commerce-intl";
import { createTestConvex, FixtureProvider } from "../support/convex-client";
import { packageDesk } from "../support/package-desk-fixture";

/* Staff bookings › Packages & vouchers: the packages, over the registered Convex functions. */

vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
// The leave question is the admin frame's; leave-questions.test.ts covers it.
vi.mock("@/hooks/use-unsaved-guard", () => ({ useUnsavedGuard: () => ({ confirmDiscard: async () => true }) }));

let root: Root;
let desk: Awaited<ReturnType<typeof packageDesk>>;
let client: ReturnType<typeof createTestConvex>;
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (name: string) => buttons().find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); };
const tap = async (name: string) => {
  for (let i = 0; i < 20 && !button(name); i++) await settle();
  expect(button(name), `${name} in: ${text()}`).toBeTruthy();
  expect(button(name)!.disabled, `${name} enabled`).toBe(false);
  await act(async () => button(name)!.click());
  await settle();
};
const field = (label: string) => document.getElementById([...document.querySelectorAll("label")].find((item) => item.textContent === label)!.htmlFor) as HTMLInputElement;
const type = (label: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), value);
  field(label).dispatchEvent(new Event("input", { bubbles: true }));
});
const show = async () => {
  await act(async () => root.render(createElement(FixtureProvider, { backend: client }, createElement(AdminVouchersView))));
  await settle();
};
const list = async () => (await desk.manager.query(api.commerce.packages.packages, {})).packages;
const part = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const group = (name: string) => document.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`)!;
/** A field inside one part of the package: several parts share their labels. */
const typeIn = (within: HTMLElement, label: string, value: string) => act(async () => {
  const input = document.getElementById([...within.querySelectorAll("label")].find((item) => item.textContent === label)!.htmlFor) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const tick = async (label: string) => {
  await act(async () => [...document.querySelectorAll("label")].find((item) => item.textContent === label)!.querySelector("input")!.click());
  await settle();
};
const pick = async (start: string) => {
  for (let i = 0; i < 20 && !buttons().some((item) => item.textContent?.startsWith(start)); i++) await settle();
  await act(async () => buttons().find((item) => item.textContent?.startsWith(start))!.click());
  await settle();
};
const switches = (sessionPackages: "off" | "everyone", mixedPackages: "off" | "everyone") => desk.t.run(async (ctx) => {
  const row = (await ctx.db.query("commerceSettings").first())!;
  await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, sessionPackages, mixedPackages } });
});

beforeAll(() => import("@/components/checkout/EditHistory"));
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desk = await packageDesk();
  // The page as this branch's manager sees it.
  client = createTestConvex({
    query: (name, args) => desk.manager.query(makeFunctionReference<"query">(name), args),
    mutation: (name, args) => track((async () => {
      const result = await desk.manager.mutation(makeFunctionReference<"mutation">(name), args);
      await client.refresh();
      return result;
    })()),
  });
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("makes a package of sessions, a robe the guest chooses and a voucher while selling is off", async () => {
  await switches("off", "off");
  await show();
  expect(part("packages-selling")?.textContent).toBe("Selling is off: Checkout shows no packages yet. The owner changes this in Checkout rules.");
  expect(text()).toContain("No packages yet.");
  expect(text()).toContain("A sold package keeps the terms it was sold with.");
  await tap("Add package");
  await type("Name", "Spa day");
  await type("Price (฿)", "6,900");
  expect(button("Save")?.disabled).toBe(true);
  await typeIn(group("Part 1: Sessions"), "Sessions", "3");
  await tick("Thai massage");
  await tap("60 min");
  await tap("Add product");
  await pick("Robe · guest chooses");
  expect(text()).toContain("Robe · guest chooses");
  await tap("Add gift voucher");
  expect(button("Add gift voucher")).toBeUndefined();
  await type("Voucher value (฿)", "20");
  expect(button("Save")?.disabled).toBe(true);
  await type("Voucher value (฿)", "500");
  await type("Days valid", "120");
  await tap("Save");
  expect(text()).toContain("Spa day saved.");
  expect(await list()).toMatchObject([{ name: "Spa day", price: 6_900_00, days: 120, onSale: true, allowTransfer: true, parts: [
    { kind: "session", units: 3, serviceIds: [desk.services.thai], durationMins: [60] }, { kind: "chooseProduct", units: 1, productId: desk.robe.productId }, { kind: "voucher", faceValue: 500_00 },
  ] }]);
  expect(part("packages-card")!.textContent).toContain("3 × Thai massage · 1 × Robe (guest chooses) · ฿500 gift voucher");
  expect((await desk.t.run((ctx) => ctx.db.query("commerceSettings").first()))?.saleSwitches).toMatchObject({ sessionPackages: "off", mixedPackages: "off" });
}, 30_000);

it("changes one for later sales only, and says so; the sold one keeps its terms", async () => {
  const { packageId, grantId } = await desk.sellPackage(await desk.guest("Maya Lin"));
  const sold = await desk.grant(grantId);
  await show();
  expect(part("packages-selling")).toBeNull();
  await tap("Change Thai 5");
  expect(part("package-editor")!.textContent).toContain("Packages already sold keep the terms they were sold with.");
  await type("Price (฿)", "6000");
  await act(async () => field("On sale at Checkout").click());
  // Someone else saved it meanwhile: refused, and nothing typed is lost.
  await desk.make({ packageId, expectedRevision: (await list())[0].revision, name: "Thai five" });
  await tap("Save");
  expect(document.querySelector('[role="alert"]')).toBeTruthy();
  expect(field("Price (฿)").value).toBe("6000");
  await tap("Cancel");
  await act(() => client.refresh());
  await tap("Change Thai five");
  await type("Price (฿)", "6000");
  await act(async () => field("On sale at Checkout").click());
  await tap("Save");
  expect(await list()).toMatchObject([{ name: "Thai five", price: 6_000_00, onSale: false }]);
  expect(part("packages-card")!.textContent).toContain("Off sale");
  expect(await desk.grant(grantId)).toEqual(sold);
  await tap("Change Thai five");
  await tap("Show history");
  for (let i = 0; i < 20 && !part("history-change") && !part("history-changes"); i++) await settle();
  expect(text()).toContain("Price: ฿5,400 → ฿6,000");
}, 30_000);

it("says which kind isn't for sale, and that money on an ended package isn't lost", async () => {
  await switches("everyone", "off");
  await show();
  expect(part("packages-selling")?.textContent).toContain("Checkout shows no packages with products or a voucher yet.");
  expect(part("packages-selling")?.textContent).not.toContain("session packages");
  expect(part("packages-expired")?.textContent).toContain("Unused sessions keep their money after the last day");
  await desk.t.run(async (ctx) => ctx.db.patch((await ctx.db.query("commerceSettings").first())!._id, { preserveExpiredPackageValue: false }));
  await act(() => client.refresh());
  await settle();
  expect(part("packages-expired")?.textContent).toContain("unused sessions end with the package");
}, 30_000);

it("takes a package off sale whatever became of its service, and lets the gone one be taken out", async () => {
  const { thai, oil } = desk.services;
  await desk.make({ name: "Two kinds", contents: [{ kind: "session", units: 5, serviceIds: [thai, oil], durationMins: [60] }, { kind: "product", units: 1, variantId: desk.robe.small }] });
  await desk.t.run(async (ctx) => {
    await ctx.db.patch(thai, { status: "archived" });
    await ctx.db.patch(desk.robe.productId, { status: "archived" });
    // And the other one has a price range since, which a new sale would need a worth for.
    await ctx.db.patch(oil, { options: [{ durationMin: 60, price: 1_000_00, rangedPrice: { minimum: 1_000_00, maximum: 2_000_00, deposit: 500_00, conditions: "By oil." } }] });
  });
  await show();
  await tap("Change Two kinds");
  expect(group("Part 1: Sessions").textContent).toContain("Thai massageNo longer offered. Untick it to take it out.");
  expect(group("Part 2: Product").textContent).toContain("Robe · SmallNo longer for sale. Change it or remove this part.");
  expect(button("Save")?.disabled).toBe(true);
  await act(async () => field("On sale at Checkout").click());
  await tap("Save");
  expect(await list()).toMatchObject([{ name: "Two kinds", onSale: false, parts: [{ serviceIds: [thai, oil] }, { variantId: desk.robe.small }] }]);
  // The keyboard goes on from what was saved, not from the top of the page.
  expect(document.activeElement?.textContent).toBe("Two kinds saved.");

  await tap("Change Two kinds");
  await act(async () => group("Part 1: Sessions").querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(group("Part 1: Sessions").textContent).not.toContain("Thai massage");
  await tap("Remove part 2: Product");
  await typeIn(group("Part 1: Sessions"), "One session alone is worth (฿)", "1500");
  await act(async () => field("On sale at Checkout").click());
  await tap("Save");
  expect(await list()).toMatchObject([{ onSale: true, parts: [{ kind: "session", serviceIds: [oil], referenceUnitPrice: 1_500_00 }] }]);
}, 30_000);

it("says what is missing while no length is chosen, and names a length no longer offered", async () => {
  await desk.make();
  await show();
  await tap("Add package");
  await type("Name", "Any massage");
  await type("Price (฿)", "5000");
  await tick("Thai massage");
  expect(button("Save")?.disabled).toBe(true);
  expect(text()).toContain("Choose at least one length to save.");
  await tap("60 min");
  expect(text()).not.toContain("Choose at least one length to save.");
  expect(button("Save")?.disabled).toBe(false);
  await tap("Cancel");
  await desk.t.run((ctx) => ctx.db.patch(desk.services.thai, { options: [{ durationMin: 90, price: 1_800_00 }], durationMin: 90 }));
  await act(() => client.refresh());
  await tap("Change Thai 5");
  await tap("60 min · no longer offered");
  await tap("90 min");
  await tap("Save");
  expect(await list()).toMatchObject([{ parts: [{ durationMins: [90] }] }]);
}, 30_000);
