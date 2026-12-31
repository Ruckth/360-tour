// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rootRouteId } from "@tanstack/react-router";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { staffAccessFor, type ShellRole } from "./admin-shell-convex";
import { askedAhead } from "../support/asked-ahead";

const state = vi.hoisted(() => ({
  section: null as string | null,
  segment: null as string | null,
  params: {} as Record<string, string>,
  staff: undefined as unknown,
  myPay: false,
  replace: vi.fn(),
  push: vi.fn(),
  httpQuery: vi.fn(),
}));
const ahead = askedAhead();
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    const name = args === "skip" ? null : getFunctionName(ref);
    return name === "services/admin:listStaff" ? state.staff : name === "services/admin:listServices" ? [] : undefined;
  },
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useQueries: () => ({}),
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => ahead.client,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("@/components/admin/RecordHistoryPanel", () => ({
  RecordHistoryPanel: () => null, ConfigurationHistoryRecords: () => null,
  HistoryDisclosure: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  ...(await import("../browser/navigation-mock")),
  useRouter: () => ({ latestLocation: () => ({ pathname: "/", search: "" }), push: state.push, replace: state.replace, prefetch: vi.fn() }),
  usePageSearchParams: () => new URLSearchParams(state.section === null ? "" : `section=${state.section}`),
  useSelectedLayoutSegment: () => state.segment,
}));
// Route modules render outside a router: their params come from the test.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: Record<string, unknown>) => ({ options, useParams: () => state.params }),
}));
vi.mock("@clerk/tanstack-react-start", () => ({
  SignOutButton: ({ children }: { children: ReactNode }) => children,
  SignInButton: ({ children }: { children: ReactNode }) => children,
}));
// The server function runs its handler in place; the read behind it is the test's.
vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-start")>()),
  createServerFn: () => ({ handler: (run: () => Promise<unknown>) => () => run() }),
}));
vi.mock("convex/browser", () => ({ ConvexHttpClient: class { query = state.httpQuery; } }));
vi.mock("@/components/staff-pay/use-my-pay", () => ({ useMyPayAvailable: () => state.myPay }));

import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { AdminStaffBookingsView } from "@/components/admin/AdminStaffBookingsView";
import { AdminStaffServicesManager } from "@/components/admin/AdminStaffServicesManager";
import { AdminStaffTabs } from "@/components/admin/AdminStaffTabs";
import { CashierAccountMenu } from "@/components/admin/CashierAccountMenu";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { adminAccessRedirect, adminNavFor, adminPageAllowed } from "@/components/admin/admin-access";
import { ADMIN_NAV, activeAdminSubLink } from "@/components/admin/admin-routes";
import { branchRouteScope } from "@/components/admin/branch/branch-selection";
import { PayScreen } from "@/components/admin/staff-pay/PayScreen";
import { StaffPayGate } from "@/components/admin/staff-pay/StaffPayGate";
import { StaffProfile } from "@/components/admin/staff-pay/StaffProfile";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { Route as ProfileRoute } from "@/start-app/routes/admin.staff.profile.$staffId";
import { Route as MyPayRoute } from "@/start-app/routes/my-pay";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { section: null, segment: null, params: {}, staff: undefined, myPay: false });
  state.replace.mockReset();
  state.push.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const access = (role: ShellRole, staffPay = false) => {
  const base = staffAccessFor(role);
  return { ...base, capabilities: { ...base.capabilities, staffPay } };
};
const staffTabs = (role: ShellRole, staffPay = false) =>
  adminNavFor(access(role, staffPay)).find((item) => item.label === "Staff bookings")?.children?.map((child) => child.label);
const render = (node: ReactNode) => act(async () => root.render(createElement(ConfirmProvider, null, node)));
const stubs = () => [...document.querySelectorAll("p")].filter((p) => p.textContent === "Coming soon.");
const as = (role: ShellRole, staffPay: boolean, node: ReactNode) => createElement(StaffAccessProvider, { access: access(role, staffPay) }, node);
/** Lets lazy chunks (the Pay screen) load. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
};
const routeComponent = (route: unknown) => (route as { options: { component: ComponentType } }).options.component;
const KANYA = { _id: "k57kanya0001", name: "Kanya Srisuk", role: "Therapist", color: "#c2410c", status: "active", workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 };
const REFUSED = "Pay isn’t available";

describe("Staff pay navigation and access", () => {
  it("shows Pay under Staff bookings only to an owner with staff pay on; never to a manager or cashier", () => {
    expect(staffTabs("owner")).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons", "Packages & vouchers"]);
    expect(staffTabs("owner", true)).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons", "Packages & vouchers", "Pay"]);
    expect(staffTabs("manager")).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons", "Packages & vouchers"]);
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

describe("Staff pay pages refuse without staff pay", () => {
  it("shows the Pay tab only to an owner with staff pay; a manager or an owner with the switch off is refused", async () => {
    for (const role of ["manager", "owner"] as const) {
      await render(as(role, false, createElement(AdminStaffBookingsView, { tab: "pay" })));
      await settle();
      expect(document.querySelector("h2")?.textContent, role).toBe(REFUSED);
      expect(document.body.textContent).not.toContain("Owner only");
    }
    await render(as("owner", true, createElement(AdminStaffBookingsView, { tab: "pay" })));
    await settle();
    expect(document.body.textContent).toContain("Owner only");
    expect(document.body.textContent).not.toContain(REFUSED);
  });

  it("refuses a staff profile to a manager and to an owner with the switch off", async () => {
    state.staff = [KANYA];
    state.params = { staffId: KANYA._id };
    const profile = routeComponent(ProfileRoute);
    for (const role of ["manager", "owner"] as const) {
      await render(as(role, false, createElement(profile)));
      expect(document.querySelector("h2")?.textContent, role).toBe(REFUSED);
      expect(document.body.textContent).not.toContain("Kanya Srisuk");
      expect(document.querySelector('aside[aria-label="Level"]')).toBeNull();
    }
    await render(as("owner", true, createElement(profile)));
    expect(document.body.textContent).toContain("Kanya Srisuk");
    expect(document.querySelector('aside[aria-label="Level"]')).not.toBeNull();
  });
});

describe("Staff bookings tab strip", () => {
  const strip = (staffPay: boolean) => render(as("owner", staffPay, createElement(ConfirmProvider, null, createElement(AdminStaffTabs, null, "panel"))));
  const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panel = () => document.querySelector<HTMLElement>('[role="tabpanel"]')!;
  const labelledBy = () => panel().getAttribute("aria-labelledby");

  it("shows Pay last only with staff pay", async () => {
    state.segment = "calendar";
    await strip(true);
    expect(tabs().map((tab) => tab.textContent)).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons", "Packages & vouchers", "Pay"]);
    state.segment = "pay";
    await strip(true);
    expect(tabs().find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("Pay");
    expect(document.getElementById(labelledBy()!)?.textContent).toBe("Pay");
  });

  it("keeps the strip reachable by keyboard on a hidden Pay: the first tab takes focus and the panel names no missing tab", async () => {
    state.segment = "pay";
    await strip(false);
    expect(tabs().map((tab) => tab.textContent)).not.toContain("Pay");
    expect(tabs().filter((tab) => tab.tabIndex === 0).map((tab) => tab.textContent)).toEqual(["Calendar"]);
    expect(tabs().some((tab) => tab.getAttribute("aria-selected") === "true")).toBe(false);
    expect(labelledBy()).toBeNull();
  });

  it("keeps Therapists selected on a staff profile, in the strip and the sidebar; Therapists opens the list", async () => {
    state.segment = "profile";
    await strip(true);
    const therapists = tabs().find((tab) => tab.textContent === "Therapists")!;
    expect(therapists.getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById(labelledBy()!)).toBe(therapists);
    await act(async () => therapists.click());
    expect(state.push).toHaveBeenCalledWith("/admin/staff/staff", { ignoreBlocker: true });
    const staffSection = ADMIN_NAV.find((item) => item.label === "Staff bookings")!;
    expect(activeAdminSubLink(staffSection, "/admin/staff/profile/k57kanya0001", null)).toBe("/admin/staff/staff");
  });
});

describe("/my-pay", () => {
  it("doesn't exist while staff pay is off or can't be read", async () => {
    const open = MyPayRoute.options.beforeLoad as unknown as () => Promise<void>;
    vi.stubEnv("VITE_CONVEX_URL", "https://example.convex.cloud");
    state.httpQuery.mockResolvedValue(true);
    await expect(open()).resolves.toBeUndefined();
    expect(getFunctionName(state.httpQuery.mock.calls[0]![0])).toBe("services/pay/me:enabled");
    const missing = { isNotFound: true, routeId: rootRouteId };
    state.httpQuery.mockResolvedValue(false);
    await expect(open()).rejects.toMatchObject(missing);
    state.httpQuery.mockRejectedValue(new Error("Offline"));
    await expect(open()).rejects.toMatchObject(missing);
    vi.unstubAllEnvs();
  });

  it("renders for a signed-in person and waits for availability from the server", async () => {
    await render(createElement(routeComponent(MyPayRoute)));
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Loading My pay");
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
    // Month loads its report; no placeholder is left.
    expect(panel().id).toBe("staff-pay-panel-month");
    expect(panel().getAttribute("aria-labelledby")).toBe("staff-pay-tab-month");
    expect(tab("Month").getAttribute("aria-selected")).toBe("true");
    expect(stubs()).toHaveLength(0);
    expect(panel().querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Loading the month");
    for (const [section, label] of [
      ["levels", "Loading levels"],
      ["groups", "Loading commission groups"],
      ["rules", "Loading level-up rules"],
    ] as const) {
      state.section = section;
      await render(createElement(PayScreen));
      expect(panel().id).toBe(`staff-pay-panel-${section}`);
      expect(panel().querySelector('[role="status"]')?.getAttribute("aria-label")).toBe(label);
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
    expect([...document.querySelectorAll('[role="status"]')].map((node) => node.getAttribute("aria-label")))
      .toEqual(["Loading level", "Loading earnings", "Loading pay plan", "Loading history"]);
    expect(document.querySelector('aside[aria-label="Level"] [role="status"]')?.getAttribute("aria-label")).toBe("Loading level");
  });

  it("shows loading, then says when the person is gone", async () => {
    await render(createElement(StaffProfile, { staffId }));
    expect(document.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Loading profile");
    expect(document.querySelector('aside[aria-label="Level"]')).toBeNull();
    state.staff = [];
    await render(createElement(StaffProfile, { staffId }));
    expect(document.body.textContent).toContain("This person isn’t on the team any more.");
    expect(document.querySelector('aside[aria-label="Level"]')).toBeNull();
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
  const openMenu = async (therapist = true) => {
    await render(createElement(StaffAccessProvider, { access: { ...access("cashier"), ...(therapist ? { therapist: true as const } : {}) } }, createElement(CashierAccountMenu)));
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Account menu"]')!.click());
  };

  it("is hidden while My pay isn't available, beside My services once it is; My services only for someone linked to a therapist", async () => {
    await openMenu(false);
    expect(document.querySelector('a[href="/service-fulfillment"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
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
