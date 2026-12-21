// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { customerLens } from "convex/shared/customerLens";
import { staffCapabilities, type StaffRole } from "convex/shared/staffTypes";

/**
 * Checkout's front-desk quick view (Customers redesign PR 6): the panel draws only what
 * pos.customers.customerQuickView returns, cashiers add tags from the list without Create, and
 * "Open full profile" needs the Customers pages.
 */

const state = vi.hoisted(() => ({
  lens: undefined as unknown,
  views: new Map<string, unknown>(),
  quickArgs: [] as unknown[],
  customerTags: undefined as unknown,
  tags: [] as unknown[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => {
    const name = getFunctionName(query);
    if (name === "pos/customers:customerLens") return [key, state.lens];
    if (name === "pos/customerTags:customerTags") return [key, state.customerTags];
    if (name === "pos/customerTags:listTags") return [key, (args as { archived?: boolean }).archived ? [] : state.tags];
    return [key, undefined];
  })),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "pos/customers:customerQuickView") {
      state.quickArgs.push(args);
      return state.views.get((args as { customerId: string }).customerId);
    }
    // The desk view never reads the profile or its money.
    throw new Error(`unexpected read ${name}`);
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!state.mutations.has(name)) state.mutations.set(name, vi.fn(async () => null));
    return state.mutations.get(name);
  },
}));

import { CustomerQuickView } from "@/components/admin/customers/CustomerQuickView";

const customerId = "cust_1" as Id<"customers">;
const keptId = "cust_kept" as Id<"customers">;
const lensFor = (role: StaffRole, companyScope = false) => customerLens({ role, companyScope, capabilities: staffCapabilities(role), finance: false });
const tag = (id: string, name: string) => ({ _id: id, name, color: "rose", customers: 1, archived: false, mergingInto: null });
const active = (extra: Record<string, unknown> = {}) => ({
  status: "active", _id: customerId, name: "Nicha Sutham", tier: "gold", contact: { kind: "phone", last4: "4821" },
  tags: [{ _id: "t1", name: "Honeymoon", color: "rose" }],
  stays: [{ villa: "Pool Villa", checkIn: "2026-12-20", checkOut: "2026-12-23", status: "confirmed", checkedIn: true }],
  visits: [{ service: "Thai massage", start: Date.UTC(2026, 11, 22, 3), status: "booked" }],
  bills: [{ _id: "ord_1", title: "Bill #12", due: 125000, currency: "THB", state: "due" }, { _id: "ord_2", title: "Bill #13", due: null, currency: "THB", state: "couponReview" }],
  balances: { credit: [{ branch: "Main", available: 45000 }], creditMerging: false, packages: [{ name: "Spa 5", branch: "Main", sessions: 3, validThrough: Date.UTC(2027, 2, 1) }] },
  partial: false, ...extra,
});

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(state, { lens: lensFor("cashier"), views: new Map([[customerId, active()]]), quickArgs: [], customerTags: { tags: [{ _id: "t1", name: "Honeymoon", color: "rose", archived: false }], full: false }, tags: [tag("t1", "Honeymoon"), tag("t2", "Sea view")], mutations: new Map() });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const onOpenBill = vi.fn();
const render = () => act(async () => root.render(createElement(CustomerQuickView, { customerId, mode: "desk", onClose: () => undefined, onOpenBill })));
const panel = () => document.querySelector<HTMLElement>('[data-testid="customer-quick-view"]')!;
const button = (text: string) => [...panel().querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
const tab = (text: string) => [...panel().querySelectorAll<HTMLElement>('[role="tab"]')].find((node) => node.textContent?.startsWith(text));
const mutation = (name: string) => state.mutations.get(name);

describe("CustomerQuickView in desk mode", () => {
  it("shows a cashier the front-desk sections only: masked contact, no full profile link, no amounts but due and usable", async () => {
    await render();
    const text = panel().textContent ?? "";
    expect(text).toContain("Nicha Sutham");
    expect(text).toContain("Gold");
    expect(text).toContain("Phone ending 4821");
    expect(text).not.toContain("Show contact");
    expect(panel().querySelector('a[href^="/admin/customers"]')).toBeNull();
    expect(text).not.toContain("Open full profile");
    expect([...panel().querySelectorAll('[role="tab"]')].map((node) => node.textContent)).toEqual(["Stays & visits", "Open bills 2", "Balances"]);
    expect(text).toContain("Pool Villa");
    expect(text).toContain("Thai massage");
    // Nothing of the full profile: no spend, unpaid strip, notes, consent, chats or merge.
    for (const hidden of ["Lifetime spend", "Unpaid", "Notes", "Consent", "Chats", "Merge", "Edit profile", "Transactions", "Activity"]) expect(text, hidden).not.toContain(hidden);
    expect(text).not.toMatch(/฿/);

    await act(async () => { tab("Open bills")!.click(); });
    const bills = panel().textContent ?? "";
    expect(bills).toContain("Bill #12");
    expect(bills).toMatch(/Due ฿1,250(\.00)?/);
    // A bill Checkout can't price yet says why, never an amount.
    expect(bills).toContain("Coupon needs review");
    expect(bills).toContain("In Checkout");
    await act(async () => { button("Open Bill #12")!.click(); });
    expect(onOpenBill).toHaveBeenCalledWith("ord_1");
  });

  it("distinguishes an incomplete read from an empty section", async () => {
    state.views.set(customerId, active({ partial: true, stays: [], visits: null, bills: null, balances: null }));
    await render();
    expect(panel().textContent).toContain("No stays or visits found in the records checked.");
    for (const label of ["Open bills", "Balances"]) {
      await act(async () => { tab(label)!.click(); });
      expect(panel().textContent).toContain("Couldn't load this section.");
    }
  });

  it("shows usable credit and sessions on Balances, and only the amounts there", async () => {
    await render();
    await act(async () => { tab("Balances")!.click(); });
    const text = panel().textContent ?? "";
    expect(text).toMatch(/Credit · Main.*฿450(\.00)? available/);
    expect(text).toContain("Spa 5 · Main");
    expect(text).toContain("3 sessions left");
    expect(text.match(/฿/g)).toHaveLength(1);
  });

  it("lets a cashier add a tag from the shared list, and never offers Create", async () => {
    await render();
    await act(async () => { panel().querySelector<HTMLButtonElement>("button[data-tag-add]")!.click(); });
    const box = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(box.placeholder).toBe("Find a tag");
    const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options().map((option) => option.textContent)).toEqual(["Sea view"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "Brand new");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(options()).toHaveLength(0);
    expect(document.body.textContent).not.toContain("Create");
    expect(document.body.textContent).toContain("No tag matches. Owners and managers add new tags.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "sea");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { options()[0].click(); });
    expect(mutation("pos/customerTags:addTag")).toHaveBeenCalledWith({ customerId, tagId: "t2" });
    expect(mutation("pos/customerTags:createTag") ?? vi.fn()).not.toHaveBeenCalled();
  });

  it("shows a branch manager the full contact the till already has, still without the full profile link", async () => {
    state.lens = lensFor("manager");
    state.views.set(customerId, active({ phone: "081 234 4821", email: "nicha@example.com" }));
    await render();
    expect(panel().querySelector('a[href="tel:081 234 4821"]')).not.toBeNull();
    expect(panel().querySelector('a[href="mailto:nicha@example.com"]')).not.toBeNull();
    expect(panel().textContent).not.toContain("Open full profile");
  });

  it("links the full profile for an owner, whose lens opens the Customers pages", async () => {
    state.lens = lensFor("owner", true);
    await render();
    expect(panel().querySelector<HTMLAnchorElement>('a[href="/admin/customers/cust_1"]')?.textContent).toContain("Open full profile");
  });

  it("hides a tab whose section the lens leaves out", async () => {
    state.lens = { ...lensFor("cashier"), quickBalances: false };
    await render();
    expect([...panel().querySelectorAll('[role="tab"]')].map((node) => node.textContent)).toEqual(["Stays & visits", "Open bills 2"]);
  });

  it("opens a merged profile's kept customer in place, and gives an archived one its name only", async () => {
    state.views.set(customerId, { status: "merged", name: "Nicha old", keptId });
    state.views.set(keptId, active({ _id: keptId, name: "Nicha kept" }));
    await render();
    expect(panel().textContent).toContain("This profile was merged into another customer.");
    await act(async () => { button("Open kept customer")!.click(); });
    expect(panel().textContent).toContain("Nicha kept");
    expect(state.quickArgs.slice(-1)[0]).toMatchObject({ customerId: keptId });

    state.views.set(customerId, { status: "archived", name: "Nicha gone" });
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render();
    expect(panel().textContent).toContain("Nicha gone");
    expect(panel().textContent).toContain("Archived customers can't be linked to a sale.");
    expect(panel().querySelector('[role="tab"]')).toBeNull();
  });
});
