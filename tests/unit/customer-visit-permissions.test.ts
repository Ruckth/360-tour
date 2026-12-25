// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customerPermissionsFor, lockedPermissions, type CustomerPermission } from "convex/shared/customerPermissions";
import { DEFAULT_CASHIER_RULES, staffCapabilities } from "convex/shared/staffTypes";
import { adminAccessRedirect, adminNavFor, adminNoAccess, adminTabBarFor, adminTillOnly, canOpenCustomers } from "@/components/admin/admin-access";
import WhatChanges from "@/components/admin/customer-visit/access/WhatChanges";
import { changesFor, countOf, firstList, isVisitTeam, otherAccess, setupOf, switchHeld, withSwitch, type Person } from "@/components/admin/customer-visit/access/people";
import { usePersonLists, type ListChange } from "@/components/admin/customer-visit/access/use-person-lists";
import { ADMIN_LANDING } from "@/components/admin/admin-routes";
import { staffAccessFor } from "./admin-shell-convex";

type Save = { args: { grantId: string; expectedRevision: number; access: CustomerPermission[] | null }; resolve: (revision: number) => void; reject: (error: Error) => void };
const server = vi.hoisted(() => ({ saves: [] as Save[] }));
vi.mock("convex/react", () => ({
  useMutation: () => (args: Save["args"]) => new Promise((resolve, reject) => server.saves.push({ args, resolve: (revision) => resolve({ revision }), reject })),
}));

/** myAccess for someone with their own list; `on`: the customer visit page. */
function listed(list: CustomerPermission[], { role = "cashier", on = true, ...more }: { role?: "cashier" | "manager"; on?: boolean; marketing?: boolean } = {}) {
  const access = staffAccessFor(role);
  return { ...access, capabilities: { ...access.capabilities, ...staffCapabilities(role, list), ...more }, ...(on && customerPermissionsFor(role, list).length ? { customerPages: true as const } : {}) };
}
const hrefs = (access: Parameters<typeof adminNavFor>[0]) => adminNavFor(access).map(({ href }) => href);

describe("navigation for someone with their own list", () => {
  it("gives the Visit team Customers alone, and brings them there from everywhere else", () => {
    const team = listed(["care", "treat"]);
    expect(hrefs(team)).toEqual(["/admin/customers"]);
    expect(adminTabBarFor(adminNavFor(team)).map(({ href }) => href)).toEqual(["/admin/customers"]);
    expect([adminNoAccess(team), adminTillOnly(team), canOpenCustomers(team)]).toEqual([false, false, false]);
    for (const path of ["/admin/chats", "/admin/today", "/admin/checkout", "/admin/checkout/receipts", "/admin/transfers", "/admin/hotel", "/admin/staff/calendar", "/admin/stock/balances", "/admin/settings", "/admin/customers/tags"]) {
      expect(adminAccessRedirect(path, null, team), path).toBe("/admin/customers");
    }
    for (const path of ["/admin/customers", "/admin/customers/abc", "/admin/customers/visit/a_abc", "/admin/customers/settings"]) expect(adminAccessRedirect(path, null, team), path).toBeNull();
  });

  it("adds Customers beside the till for someone who takes payments, who then has navigation", () => {
    const desk = listed(["book", "money"]);
    expect(hrefs(desk)).toEqual(expect.arrayContaining(["/admin/checkout", "/admin/transfers", "/admin/customers"]));
    expect(hrefs(desk)).toHaveLength(3);
    expect(adminTillOnly(desk)).toBe(false);
    expect(adminAccessRedirect("/admin/chats", null, desk)).toBe("/admin/checkout");
    expect(adminAccessRedirect("/admin/customers", null, desk)).toBeNull();
  });

  it("adds Customers to a manager's sections", () => {
    const today = hrefs(staffAccessFor("manager")), lead = hrefs(listed(["openAll"], { role: "manager" })), near = hrefs(listed([], { role: "manager" }));
    expect(lead.filter((href) => href !== "/admin/customers")).toEqual(today);
    expect(lead).toContain("/admin/customers");
    // Chats and leads are about anybody, so without "Open any customer" they go.
    expect(near).toEqual(lead.filter((href) => href !== "/admin/chats" && href !== "/admin/leads"));
    for (const page of ["/admin/chats", "/admin/leads"]) {
      expect(adminAccessRedirect(page, null, listed([], { role: "manager" }))).toBe(ADMIN_LANDING);
      for (const open of [listed(["openAll"], { role: "manager" }), staffAccessFor("manager")]) expect(adminAccessRedirect(page, null, open)).toBeNull();
    }
  });

  it("with the page off, a list without the till has no admin, and one with it is a till as before", () => {
    const team = listed(["care"], { on: false }), desk = listed(["book", "money"], { on: false });
    expect(adminNoAccess(team)).toBe(true);
    expect(hrefs(team)).toEqual([]);
    expect(adminTillOnly(desk)).toBe(true);
    expect(adminAccessRedirect("/admin/customers", null, desk)).toBe("/admin/checkout");
    expect(adminNoAccess(listed([]))).toBe(true);
  });

  it("leaves a marketing grant its own section", () => {
    expect(hrefs(listed(["care"], { on: false, marketing: true }))).toEqual(["/admin/marketing/dashboard"]);
  });
});

const person = (role: Person["role"], access: CustomerPermission[] | null, more: Partial<Person> = {}): Person => ({
  grantId: `grant_${role}` as Person["grantId"], revision: 1, name: null, email: "someone@example.com", role, claimed: true, expired: false, branchIds: [], access,
  permissions: customerPermissionsFor(role, access ?? undefined), locked: lockedPermissions(role), registrationPropertyIds: [], staffId: null, other: { marketing: null, stock: false }, ...more,
});

describe("the words and rules of the table", () => {
  it("says how someone is set up, never their role", () => {
    expect([
      person("owner", null), person("cashier", null), person("cashier", ["care"]), person("cashier", ["care", "money"]), person("manager", ["care"]),
      person("cashier", ["care"], { claimed: false }), person("cashier", ["care"], { claimed: false, expired: true }), person("manager", null, { claimed: false }),
    ].map(setupOf)).toEqual(["Everything", "Today’s rules", "Visit team", "Own list", "Own list", "Visit team · invited", "Visit team · invite expired", "Today’s rules · invited"]);
    expect(countOf(person("manager", ["care"]))).toBe("3 of 15");
    expect(isVisitTeam(person("manager", []))).toBe(false);
  });

  it("names in one line the other access someone keeps, and says when Marketing comes without sales", () => {
    const other = { marketing: "viewer" as const, stock: true };
    expect(otherAccess(person("cashier", ["care"], { other }))).toBe("Also has Marketing (Viewer, without sales) and Stock. Marketing is set in Settings › Team. Stock is set in Stock.");
    expect(otherAccess(person("cashier", ["money"], { other: { ...other, stock: false } }))).toBe("Also has Marketing (Viewer). Marketing is set in Settings › Team.");
    expect(otherAccess(person("cashier", null, { other: { marketing: null, stock: true } }))).toBe("Also has Stock. Stock is set in Stock.");
    expect(otherAccess(person("cashier", ["care"]))).toBeNull();
  });

  it("reads what a first list gives and takes before it is saved: refunds a cashier did alone, when a fix needed a manager", async () => {
    const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
    const today = person("cashier", null), rules = { ...DEFAULT_CASHIER_RULES, refund: "cashier" as const, paymentFix: "manager" as const };
    const list = firstList(today, rules), changes = changesFor(today, rules, list);
    expect(list).not.toContain("refund");
    expect(changes.loses).toContain("Refunds without asking a manager");
    await act(async () => root.render(createElement(WhatChanges, { name: "Mia", ...changes })));
    const [gets, loses] = [...host.querySelectorAll('[role="list"]')].map((lines) => [...lines.children].map((line) => line.textContent));
    expect([gets, loses]).toEqual([changes.gains, changes.loses]);
    expect(host.textContent).toContain("Mia loses");
    // When all three are the cashier's, the list keeps them and nothing of the till goes.
    const own = { ...rules, paymentFix: "cashier" as const, voidPaidSale: "cashier" as const };
    expect(changesFor(today, own, firstList(today, own)).loses.filter((line) => /Refund|payment|receipt/i.test(line))).toEqual([]);
    await act(async () => root.unmount());
    host.remove();
  });

  it("takes refund away with money, and holds what can't move", () => {
    expect(withSwitch(["book", "money", "refund"], "money", false)).toEqual(["book"]);
    expect(withSwitch(["book"], "book", true)).toEqual(["book"]);
    expect(switchHeld(person("manager", []), "money")).toBe("Managers always have this.");
    expect(switchHeld(person("cashier", ["care"]), "refund")).toBe("Needs “See money” first.");
    expect(switchHeld(person("cashier", ["money"]), "refund")).toBeNull();
  });
});

describe("tapping switches", () => {
  let root: Root, hook: ReturnType<typeof usePersonLists>;
  const show = (value: ReturnType<typeof usePersonLists>) => { hook = value; };
  function Probe({ people }: { people: Person[] }) {
    show(usePersonLists(people));
    return null;
  }
  const draw = (people: Person[]) => act(async () => root.render(createElement(Probe, { people })));
  const shown = () => hook.people?.[0].access;
  /** Taps right after each other, before the server answered any. */
  const taps = async (of: Person, ...lists: ListChange["access"][]) => {
    const saves: Promise<boolean | Error>[] = [];
    await act(async () => { for (const access of lists) saves.push(hook.save(of, { access }).catch((error: Error) => error)); });
    return { saves };
  };
  const answer = (index: number, how: number | Error) => act(async () => { if (typeof how === "number") server.saves[index].resolve(how); else server.saves[index].reject(how); });
  beforeEach(() => { server.saves = []; root = createRoot(document.body.appendChild(document.createElement("div"))); });
  afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); });

  it("shows each tap at once and sends them one after the other, each on the last revision", async () => {
    const someone = person("cashier", ["care"], { revision: 4 });
    await draw([someone]);
    const { saves: [first, second] } = await taps(someone, ["care", "note"], ["care", "note", "book"]);
    expect(shown()).toEqual(["care", "note", "book"]);
    expect(server.saves.map(({ args }) => args.expectedRevision)).toEqual([4]);
    await answer(0, 5);
    expect(await first).toBe(true);
    expect(server.saves[1].args).toMatchObject({ expectedRevision: 5, access: ["care", "note", "book"] });
    // The list still answers with the old row: the screen keeps what was tapped.
    expect(shown()).toEqual(["care", "note", "book"]);
    await answer(1, 6);
    expect(await second).toBe(true);
    await draw([person("cashier", ["care", "note", "book"], { revision: 6 })]);
    expect(shown()).toEqual(["care", "note", "book"]);
  });

  it("goes back to what is saved when one is refused, and drops the taps behind it", async () => {
    const someone = person("cashier", ["care"], { revision: 4 });
    await draw([someone]);
    const { saves: [first, second] } = await taps(someone, [], ["note"]);
    const stale = new ConvexError({ code: "STALE", message: "Someone changed this person's access." });
    await answer(0, stale);
    expect(await first).toBe(stale);
    expect(await second).toBe(false);
    expect(server.saves).toHaveLength(1);
    expect(shown()).toEqual(["care"]);
    // The next tap starts from the row as it is now.
    await draw([person("cashier", ["care", "book"], { revision: 7 })]);
    await taps(person("cashier", ["care", "book"], { revision: 7 }), ["book"]);
    expect(server.saves[1].args.expectedRevision).toBe(7);
  });
});
