// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import { makeFunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { Component, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "../../convex/schema";
import { seedTestBranch } from "../../convex/testing/staff.test-support";
import messages from "../../messages/en.json";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { NewBookingDialog } from "@/components/admin/NewBookingDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { act, track } from "../support/checkout-act";
import { createTestConvex, FixtureProvider } from "../support/convex-client";
import { settle } from "../support/two-people";

/* Front desk: a cashier with "Bookings and check-in" switched on in Team. They book villas, without the search in saved guests. */
vi.setConfig({ testTimeout: 30_000 });
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/reui/phone-input", () => ({
  PhoneInput: ({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) =>
    createElement("input", { id, value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }),
}));
const modules = import.meta.glob("/convex/**/*.ts");
let root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); root = createRoot(document.body.appendChild(document.createElement("div"))); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

class Page extends Component<{ children?: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? createElement("p", { id: "crashed" }, String(this.state.error.message)) : this.props.children; }
}
const intl = { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
const input = (id: string) => document.getElementById(id) as HTMLInputElement;

for (const [who, role, customerAccess] of [["a manager", "manager", undefined], ["front desk", "cashier", ["today", "bookings"]]] as const) it(`New booking stays open while ${who} types the guest's name`, async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const branch = await seedTestBranch(ctx);
    await ctx.db.insert("staffGrants", { email: "desk@example.com", tokenIdentifier: "desk", role, branchIds: [branch], ...(customerAccess ? { customerAccess: [...customerAccess] } : {}), createdAt: 1, updatedAt: 1, updatedByEmail: "owner@example.com" });
    await ctx.db.insert("properties", { slug: "villa-1", name: "Villa 1", tagline: "", description: "", pricePerNight: 100, currency: "THB", maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 1, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active" });
  });
  const desk = t.withIdentity({ email: "desk@example.com", emailVerified: true, tokenIdentifier: "desk" });
  const access = await desk.query(api.auth.staffAccess.myAccess, {});
  expect(access.capabilities.bookings).toBe(true);
  const villas = await desk.query(api.catalog.properties.adminList, {});
  const client = createTestConvex({
    query: (name, args) => desk.query(makeFunctionReference<"query">(name), args),
    mutation: (name, args) => track(desk.mutation(makeFunctionReference<"mutation">(name), args)),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => root.render(createElement(Page, null, createElement(FixtureProvider, { backend: client }, createElement(IntlProvider, intl,
    createElement(StaffAccessProvider, { access: access as never }, createElement(ConfirmProvider, null, createElement(NewBookingDialog, {
      properties: villas as never, prefill: { checkIn: "2027-03-12", checkOut: "2027-03-14" }, onClose: vi.fn(), onCreated: vi.fn(), onBlockInstead: vi.fn(),
    }))))))));
  await settle();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input("nb-name"), "Ma");
    input("nb-name").dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
  await settle();
  expect(document.getElementById("crashed")?.textContent).toBeUndefined();
  expect(input("nb-name").value).toBe("Ma");
});
