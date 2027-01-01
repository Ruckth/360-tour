// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import { IntlProvider } from "use-intl";
import { staffAccessFor, type ShellRole } from "./admin-shell-convex";

const state = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, calls: [] as [string, Record<string, unknown>][], fail: "" }));
const answer = (ref: FunctionReference<"query">, args?: unknown) => args === "skip" ? undefined : state.answers[getFunctionName(ref)];
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => answer(ref, args),
  useMutation: (ref: FunctionReference<"mutation">) => async (args: Record<string, unknown>) => {
    const name = getFunctionName(ref);
    state.calls.push([name, args]);
    if (name === state.fail) throw new Error("The connection dropped.");
    return { archivedAt: 5 };
  },
  useAction: () => vi.fn(),
  useConvex: () => ({ query: async (ref: FunctionReference<"query">) => { const found = answer(ref); return found === undefined ? [] : found; } }),
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("@/components/admin/RecordHistoryPanel", () => ({
  RecordHistoryPanel: () => null, ConfigurationHistoryRecords: () => null, HistoryDisclosure: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  ...(await import("../browser/navigation-mock")),
  useRouter: () => ({ latestLocation: () => ({ pathname: "/", search: "" }), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), usePageSearchParams: () => new URLSearchParams(), usePathname: () => "/admin/staff/staff",
}));

import commerce from "../../messages/commerce/en.json";
import { AdminStaffServicesManager } from "@/components/admin/AdminStaffServicesManager";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";

const intl = { locale: "en", messages: commerce, children: null } satisfies ComponentProps<typeof IntlProvider>;
const EMAIL = "therapist@example.com";
const therapist = { _id: "staff1", name: "Mali Example", role: "Therapist", color: "#c2410c", status: "active", workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 };
const person = (role: "cashier" | "owner") => ({
  email: EMAIL, role, desk: { noTill: false, bookings: false, approve: false }, separateMarketingAccount: false,
  staffGrant: { id: "grant1", revision: 3, role, claimed: true }, marketingGrant: { id: "marketing1", revision: 2, role: "viewer", claimed: true },
});

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { calls: [], fail: "", answers: {
    "services/admin:listStaff": [therapist], "services/admin:listServices": [],
    "services/admin:countUpcomingAppointments": 0, "services/intake:linkedAccounts": [{ staffId: "staff1", email: EMAIL }], "auth/staffAccess:listPeople": [person("cashier")],
    "services/pay/months:unpaid": null,
  } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
const button = (text: string, within: ParentNode = document) => [...within.querySelectorAll("button")].find((one) => one.textContent?.trim() === text || one.getAttribute("aria-label") === text);
const tick = () => document.querySelector<HTMLInputElement>('[role="alertdialog"] input[type="checkbox"], [role="dialog"] input[type="checkbox"]');
async function ask(role: ShellRole) {
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(StaffAccessProvider, { access: staffAccessFor(role) },
    createElement(ConfirmProvider, null, createElement(AdminStaffServicesManager, { section: "staff" }))))));
  await act(async () => button("Archive Mali Example")!.click());
  await settle();
}
async function agree() {
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button, [role="dialog"] button')].find((one) => one.textContent?.trim().startsWith("Archive"))!.click());
  await settle();
}
const removed = () => state.calls.filter(([name]) => name.endsWith("setGrant"));

describe("archiving a therapist who signs in", () => {
  it("offers Remove access too, ticked, and ends the desk and Marketing access after archiving", async () => {
    await ask("owner");
    expect(document.body.textContent).toContain(`${EMAIL} still signs in: Cashier and Marketing`);
    expect(tick()?.checked).toBe(true);
    await agree();
    expect(state.calls.map(([name]) => name)).toEqual(["services/commands/archiveStaff:archiveStaff", "auth/staffAccess:setGrant", "marketing/access:setGrant"]);
    expect(removed().map(([, args]) => args)).toEqual([
      expect.objectContaining({ email: EMAIL, role: null, expectedGrant: { id: "grant1", revision: 3 } }),
      expect.objectContaining({ email: EMAIL, role: null, expectedGrant: { id: "marketing1", revision: 2 } }),
    ]);
    expect(document.body.textContent).toContain("Mali Example archived, access removed");
  });

  it("also names and ends Marketing access the same sign-in holds under a second email, with or without desk access", async () => {
    const marketing = { id: "marketing2", revision: 5, role: "viewer", email: "second@example.com" };
    state.answers["services/intake:linkedAccounts"] = [{ staffId: "staff1", email: EMAIL, marketing }];
    state.answers["auth/staffAccess:listPeople"] = [{ ...person("cashier"), marketingGrant: null }];
    await ask("owner");
    expect(document.body.textContent).toMatch(new RegExp(`${EMAIL} still signs in: Cashier and Marketing .*\\(second@example.com\\)`));
    await agree();
    expect(removed().map(([, args]) => args)).toEqual([
      expect.objectContaining({ email: EMAIL, role: null }), { email: "second@example.com", role: null, expectedGrant: { id: "marketing2", revision: 5 } },
    ]);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    state.calls = [];
    state.answers["services/intake:linkedAccounts"] = [{ staffId: "staff1", email: null, marketing }];
    await ask("owner");
    expect(document.body.textContent).toContain("second@example.com still signs in: Marketing");
    await agree();
    expect(removed()).toHaveLength(1);
  });

  it("says that My pay goes with the sign-in while a month of theirs isn't paid", async () => {
    await ask("owner");
    expect(document.body.textContent).not.toContain("My pay");
    await act(async () => button("Cancel")!.click());
    state.answers["services/pay/months:unpaid"] = "2026-12";
    await ask("owner");
    expect(document.body.textContent).toContain("Then they can’t see My pay either, and December isn’t marked paid yet.");
    expect(tick()?.checked).toBe(true);
  });

  it("leaves the access when it is unticked", async () => {
    await ask("owner");
    await act(async () => tick()!.click());
    await agree();
    expect(removed()).toEqual([]);
    expect(document.body.textContent).toContain("Mali Example archived");
  });

  it("never offers it for an owner's access, or to someone who can't manage the team", async () => {
    state.answers["auth/staffAccess:listPeople"] = [person("owner")];
    await ask("owner");
    expect(document.body.textContent).toContain("An owner’s access stays.");
    expect(tick()).toBeNull();
    await agree();
    expect(removed()).toEqual([]);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await ask("manager");
    expect(document.body.textContent).not.toContain(EMAIL);
    expect(tick()).toBeNull();
  });

  it("says so when they are archived and the access is still there", async () => {
    state.fail = "auth/staffAccess:setGrant";
    await ask("owner");
    await agree();
    expect(document.body.textContent).toContain("Mali Example is archived but still has access.");
  });
});

describe("the sign-in of a therapist", () => {
  it("offers only people who accepted and are linked to nobody else, and says who is linked with Unlink", async () => {
    const { SignInPicker, StaffSignIn } = await import("@/components/admin/StaffSignIn");
    state.answers["auth/staffAccess:listPeople"] = [person("cashier")];
    await act(async () => root.render(createElement(SignInPicker, { value: "", onChange: () => undefined })));
    expect(document.body.textContent).toContain("Nobody on the team is free to link.");
    expect(document.querySelector('a[href="/admin/settings?tab=team"]')?.textContent).toBe("Invite");
    await act(async () => root.render(createElement(StaffSignIn, { staffId: "staff1" as never, name: "Mali Example" })));
    expect(document.body.textContent).toContain(`Signs in as ${EMAIL}`);
    await act(async () => button("Unlink")!.click());
    expect(state.calls).toEqual([["services/intake:setFulfillmentAccount", { staffId: "staff1", email: null }]]);
  });
});
