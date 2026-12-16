// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { staffAccessFor, type ShellRole } from "./admin-shell-convex";

const state = vi.hoisted(() => ({
  section: null as string | null,
  staff: undefined as unknown,
  myPay: false,
  replace: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    const name = args === "skip" ? null : getFunctionName(ref);
    return name === "services/admin:listStaff" ? state.staff : name === "services/admin:listServices" ? [] : undefined;
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => ({}),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("@/components/admin/RecordHistoryPanel", () => ({
  RecordHistoryPanel: () => null, ConfigurationHistoryRecords: () => null,
  HistoryDisclosure: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  useRouter: () => ({ push: vi.fn(), replace: state.replace, prefetch: vi.fn() }),
  usePageSearchParams: () => new URLSearchParams(state.section === null ? "" : `section=${state.section}`),
}));
vi.mock("@clerk/tanstack-react-start", () => ({ SignOutButton: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/staff-pay/use-my-pay", () => ({ useMyPayAvailable: () => state.myPay }));

import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { AdminStaffServicesManager } from "@/components/admin/AdminStaffServicesManager";
import { CashierAccountMenu } from "@/components/admin/CashierAccountMenu";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { adminAccessRedirect, adminNavFor, adminPageAllowed } from "@/components/admin/admin-access";
import { branchRouteScope } from "@/components/admin/branch/branch-selection";
import { PayScreen } from "@/components/admin/staff-pay/PayScreen";
import { StaffPayGate } from "@/components/admin/staff-pay/StaffPayGate";
import { StaffProfile } from "@/components/admin/staff-pay/StaffProfile";
import { StaffAccessProvider } from "@/components/admin/staff-access";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { section: null, staff: undefined, myPay: false });
  state.replace.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const access = (role: ShellRole, staffPay = false) => {
  const base = staffAccessFor(role);
  return { ...base, capabilities: { ...base.capabilities, staffPay } };
};
const staffTabs = (role: ShellRole, staffPay = false) =>
  adminNavFor(access(role, staffPay)).find((item) => item.label === "Staff bookings")?.children?.map((child) => child.label);
const render = (node: ReactNode) => act(async () => root.render(node));
const stubs = () => [...document.querySelectorAll("p")].filter((p) => p.textContent === "Coming soon.");

describe("Staff pay navigation and access", () => {
  it("shows Pay under Staff bookings only to an owner with staff pay on; never to a manager or cashier", () => {
    expect(staffTabs("owner")).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons"]);
    expect(staffTabs("owner", true)).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons", "Pay"]);
    expect(staffTabs("manager")).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons"]);
    expect(staffTabs("cashier")).toBeUndefined();
    expect(staffTabs(null)).toBeUndefined();
  });

  it("refuses the Pay tab and staff profiles without staff pay, and keeps them company-wide", () => {
    for (const path of ["/admin/staff/pay", "/admin/staff/profile/k57abcdef"]) {
      expect(adminPageAllowed(path, null, access("owner").capabilities, true), path).toBe(false);
      expect(adminPageAllowed(path, null, access("owner", true).capabilities, true), path).toBe(true);
      expect(adminPageAllowed(path, null, access("manager").capabilities), path).toBe(false);
      expect(adminAccessRedirect(path, null, access("cashier")), path).toBe("/admin/checkout");
      expect(branchRouteScope(path), path).toBe("company");
    }
    // The other Staff bookings tabs are unchanged.
    expect(adminPageAllowed("/admin/staff/roster", null, access("manager").capabilities)).toBe(true);
    expect(branchRouteScope("/admin/staff/calendar")).toBe("branch");
    expect(branchRouteScope("/admin/staff/payments")).toBe("branch");
  });

  it("says Pay isn't available unless this person has staff pay", async () => {
    const page = (staffPay: boolean) => render(createElement(StaffAccessProvider, { access: access("owner", staffPay) },
      createElement(StaffPayGate, null, createElement("p", { id: "pay" }, "Pay"))));
    await page(false);
    expect(document.getElementById("pay")).toBeNull();
    expect(document.querySelector("h2")?.textContent).toBe("Pay isn’t available");
    await page(true);
    expect(document.getElementById("pay")).not.toBeNull();
    // Without access data (isolated fixtures) the admin reads as an owner, with the switch off.
    await render(createElement(StaffPayGate, null, createElement("p", { id: "pay" }, "Pay")));
    expect(document.getElementById("pay")).toBeNull();
  });
});

describe("Pay tab", () => {
  const panel = () => document.querySelector<HTMLElement>('[role="tabpanel"]')!;
  const tab = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent === label)!;

  it("opens the section named by ?section=, Month by default, with the owner-only header", async () => {
    await render(createElement(PayScreen));
    // The badge sits in the heading, after the title.
    expect(document.querySelector("h1, h2")?.textContent).toBe("PayOwner only");
    expect(document.body.textContent).toContain("Salary, commission and levels for the spa team. Staff see only their own.");
    expect([...document.querySelectorAll('[role="tab"]')].map((button) => button.textContent)).toEqual(["Month", "Levels", "Commission groups", "Level-up rules"]);
    // Month shows the requests (PR7) above the month (PR8): two stubs.
    expect(panel().id).toBe("staff-pay-panel-month");
    expect(panel().getAttribute("aria-labelledby")).toBe("staff-pay-tab-month");
    expect(tab("Month").getAttribute("aria-selected")).toBe("true");
    expect(stubs()).toHaveLength(2);
    for (const section of ["levels", "groups", "rules"]) {
      state.section = section;
      await render(createElement(PayScreen));
      expect(panel().id).toBe(`staff-pay-panel-${section}`);
      expect(stubs()).toHaveLength(1);
    }
    state.section = "bogus";
    await render(createElement(PayScreen));
    expect(panel().id).toBe("staff-pay-panel-month");
  });

  it("replaces the URL when a section is picked, without a history entry", async () => {
    await render(createElement(PayScreen));
    await act(async () => tab("Commission groups").click());
    expect(state.replace).toHaveBeenLastCalledWith("/admin/staff/pay?section=groups", { scroll: false });
    state.section = "groups";
    await render(createElement(PayScreen));
    await act(async () => tab("Month").click());
    expect(state.replace).toHaveBeenLastCalledWith("/admin/staff/pay", { scroll: false });
  });
});

describe("Staff profile", () => {
  const staffId = "k57kanya0001" as Id<"staff">;
  const kanya = { _id: staffId, name: "Kanya Srisuk", role: "Therapist", color: "#c2410c", status: "active", workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 };

  it("lays out the level aside and the earnings, pay plan and history column", async () => {
    state.staff = [{ ...kanya, _id: "k57other0001", name: "Ying Panya" }, kanya];
    await render(createElement(StaffProfile, { staffId }));
    expect(document.querySelector("h1, h2")?.textContent).toBe("Kanya SrisukTherapist");
    expect(document.querySelector('nav[aria-label="Breadcrumb"]')?.textContent).toBe("Staff bookingsTherapists");
    expect(document.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href")).toBe("/admin/staff/staff");
    const calendar = [...document.querySelectorAll("a")].find((a) => a.textContent === "Calendar")!;
    expect(calendar.getAttribute("href")).toBe(`/admin/staff/calendar?staff=${staffId}`);
    expect(stubs()).toHaveLength(4);
    expect(stubs().every((p) => p.dataset.staffId === staffId)).toBe(true);
    expect(document.querySelectorAll('aside[aria-label="Level"] p')).toHaveLength(1);
  });

  it("shows loading, then says when the person is gone", async () => {
    await render(createElement(StaffProfile, { staffId }));
    expect(document.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Loading profile");
    expect(stubs()).toHaveLength(0);
    state.staff = [];
    await render(createElement(StaffProfile, { staffId }));
    expect(document.body.textContent).toContain("This person isn’t on the team any more.");
    expect(stubs()).toHaveLength(0);
  });
});

const intl = { locale: "en", messages: commerce, children: null } satisfies ComponentProps<typeof IntlProvider>;

describe("Therapists list", () => {
  it("links each name to the profile only while this person has staff pay; the edit button stays", async () => {
    state.staff = [{ _id: "k57kanya0001", name: "Kanya Srisuk", role: "Therapist", color: "#c2410c", status: "active", workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 }];
    const list = (staffPay: boolean) => render(createElement(IntlProvider, intl,
      createElement(StaffAccessProvider, { access: access("owner", staffPay) },
        createElement(ConfirmProvider, null, createElement(AdminStaffServicesManager, { section: "staff" })))));
    await list(false);
    expect(document.querySelector('a[href^="/admin/staff/profile/"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Edit Kanya Srisuk"]')).not.toBeNull();
    await list(true);
    expect(document.querySelector('a[href="/admin/staff/profile/k57kanya0001"]')?.textContent).toBe("Kanya Srisuk");
    expect(document.querySelector('button[aria-label="Edit Kanya Srisuk"]')).not.toBeNull();
  });
});

describe("My pay link", () => {
  const openMenu = async () => {
    await render(createElement(CashierAccountMenu));
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Account menu"]')!.click());
  };

  it("is hidden while My pay isn't available, beside My services once it is", async () => {
    await openMenu();
    expect(document.querySelector('a[href="/service-fulfillment"]')).not.toBeNull();
    expect(document.querySelector('a[href="/my-pay"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    state.myPay = true;
    await openMenu();
    expect(document.querySelector('a[href="/my-pay"]')?.textContent?.trim()).toBe("My pay");
  });
});
