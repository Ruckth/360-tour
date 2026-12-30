// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import type { Doc, Id } from "convex/_generated/dataModel";
import { SERVICE_SUPPLY_LIMIT } from "convex/shared/commerce/stock";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { AppointmentSheet } from "@/components/admin/AppointmentSheet";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { ServiceSuppliesEditor, useServiceSupplies } from "@/components/admin/ServiceSuppliesEditor";
import { MovementInspectSheet } from "@/components/stock/MovementInspectSheet";

const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
const mocks = vi.hoisted(() => ({ queries: {} as Record<string, unknown>, pages: {} as Record<string, unknown[]>, requested: [] as [string, unknown][] }));
vi.mock("@/platform/localized-navigation", () => ({ Link: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
vi.mock("@/components/admin/AppointmentFinancials", () => ({ AppointmentFinancials: () => null, AppointmentMoneyBlock: () => null }));
vi.mock("@/components/admin/AppointmentHistory", () => ({ AppointmentHistory: () => null }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    mocks.requested.push([getFunctionName(ref), args]);
    return args === "skip" ? undefined : mocks.queries[getFunctionName(ref)];
  },
  useMutation: () => vi.fn(),
  useQueries: () => ({}),
  usePaginatedQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
    ({ results: args === "skip" ? [] : mocks.pages[getFunctionName(ref)] ?? [], status: "Exhausted", loadMore: vi.fn() }),
}));

let root: Root;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));
const quantity = (variantId: string) => document.getElementById(`sv-supply-${variantId}`) as HTMLInputElement;
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const buttons = () => [...document.querySelectorAll("button")];

function Editor() {
  return createElement(ServiceSuppliesEditor, { supplies: useServiceSupplies("svc_1" as Id<"services">), disabled: false });
}
const line = (variantId: string, productName: string, active = true) => ({ variantId, productName, label: "", quantity: 2, active });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.queries = {};
  mocks.pages = {};
  mocks.requested = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("explains inactive items, marks added ones and moves focus to the new quantity", async () => {
  mocks.queries["services/admin:serviceSupplies"] = { revision: 1, lines: [line("old", "Old balm", false)] };
  mocks.pages["commerce/stock:supplyItems"] = [
    { variantId: "old", productName: "Old balm", label: "" },
    { variantId: "oil", productName: "Massage oil", label: "Standard", sku: "OIL", stockUnit: "ml" },
  ];
  await render(createElement(Editor));
  expect(document.body.textContent).toContain("each time a visit is marked Completed, at the branch of its paid bill or else the primary branch");
  expect(document.body.textContent).toContain("Inactive item · still deducted until removed");
  expect(quantity("old").disabled).toBe(true);

  await act(async () => buttons().find(button => button.textContent === "Add supply")!.click());
  const added = buttons().find(button => button.textContent?.startsWith("Old balm"))!;
  expect(added.disabled).toBe(true);
  expect(added.textContent).toContain("Added");
  await act(async () => buttons().find(button => button.textContent?.startsWith("Massage oil"))!.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
  expect(document.activeElement).toBe(quantity("oil"));
  expect(quantity("oil").nextElementSibling?.textContent).toBe("ml");
  expect(quantity("old").nextElementSibling?.textContent).toBe("units");

  await type(quantity("oil"), "1.5");
  expect(quantity("oil").getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(quantity("oil").getAttribute("aria-describedby")!)?.textContent).toBe("Enter a whole quantity of at least 1.");
  expect(quantity("old").hasAttribute("aria-invalid")).toBe(false);
});

it("says why no more supplies can be added at the limit", async () => {
  const lines = Array.from({ length: SERVICE_SUPPLY_LIMIT }, (_, index) => line(`item${index}`, `Item ${index}`));
  mocks.queries["services/admin:serviceSupplies"] = { revision: 1, lines };
  await render(createElement(Editor));
  expect(buttons().some(button => button.textContent === "Add supply")).toBe(false);
  expect(document.body.textContent).toContain(`A service can use up to ${SERVICE_SUPPLY_LIMIT} supplies. Remove one to add another.`);
});

const start = Date.parse("2030-01-10T14:00:00+07:00");
const appointment = {
  _id: "appt0001" as Id<"appointments">, _creationTime: start, serviceId: "svc0thai" as Id<"services">, staffId: "staff0nok" as Id<"staff">,
  serviceNameSnapshot: "Thai massage", staffNameSnapshot: "Nok", status: "completed", paymentStatus: "paid", price: 80000, currency: "THB",
  revision: 2, start, end: start + 3_600_000, blockedUntil: start + 3_600_000, guestName: "Somchai", guestPhone: "", guestPhoneDigits: "",
  amountPaid: 80000, amountRefunded: 0, source: "admin", confirmationCode: "SVC-0001", accessToken: "fixture", createdAt: start,
} as Doc<"appointments">;
const sheet = (row: Doc<"appointments">) => createElement(AppointmentSheet, {
  appointment: row, services: [], staffById: new Map(), serviceById: new Map(), onBookAgain: vi.fn(), onClose: vi.fn(),
});

it("lists the supplies a completed visit used, with any shortage", async () => {
  mocks.queries["services/admin:appointmentSupplies"] = [
    { variantId: "oil", productName: "Massage oil", label: "Standard", stockUnit: "ml", postedQuantity: 10, shortage: { quantity: 20, unpostedQuantity: 10 } },
    { variantId: "towel", productName: "Towel set", label: "", postedQuantity: 3, shortage: { quantity: 3, unpostedQuantity: 0 } },
    { variantId: "cream", productName: "Cream", label: "", postedQuantity: 0, shortage: { quantity: 2, unpostedQuantity: 2 } },
    { variantId: "stones", productName: "Hot stones", label: "", postedQuantity: 1, shortage: null },
  ];
  await render(sheet(appointment));
  const row = [...document.querySelectorAll("dt")].find(term => term.textContent === "Supplies used")!.nextElementSibling!;
  expect([...row.querySelectorAll("li")].map(item => item.textContent)).toEqual([
    "Massage oil · Standard10 mlOnly 10 of 20 ml deducted: not enough free stock. Flagged for recount.",
    "Towel set3 unitsStock went below zero. Flagged for recount.",
    "Cream0 unitsNone of 2 units deducted: not enough free stock. Flagged for recount.",
    "Hot stones1 unit",
  ]);

  mocks.requested = [];
  await render(sheet({ ...appointment, status: "in_service" }));
  expect(mocks.requested.filter(([name]) => name === "services/admin:appointmentSupplies").every(([, args]) => args === "skip")).toBe(true);
  expect(document.body.textContent).not.toContain("Supplies used");
});

it("says how an unpaid visit will be paid, and stops once it is paid", async () => {
  await render(sheet({ ...appointment, status: "booked", paymentStatus: "unpaid", payPlan: "at_spa" }));
  expect([...document.querySelectorAll("dt")].find(term => term.textContent === "How it’s paid")!.nextElementSibling!.textContent).toBe("Pays at the spa");
  await render(sheet({ ...appointment, payPlan: "at_spa" }));
  expect(document.body.textContent).not.toContain("How it’s paid");
});

it("opens the appointment from a service use movement", async () => {
  mocks.queries["commerce/stock:getMovement"] = {
    itemLabel: "Massage oil", kind: "service_use", delta: -20, before: 50, after: 30, actorLabel: "Nok", createdAt: start,
    canCorrect: false, reversibleQuantity: 0, sourceId: "appt0001", sourceRef: "SVC-0001", reports: [],
  };
  await render(createElement(MovementInspectSheet, {
    branchId: "branch_1" as Id<"branches">, movementId: "move_1" as Id<"stockMovements">,
    access: { read: true, lead: false } as ComponentProps<typeof MovementInspectSheet>["access"], reportContext: null, onClose: vi.fn(), onSuccess: vi.fn(),
  }));
  const link = [...document.querySelectorAll("a")].find(anchor => anchor.textContent === "Open appointment");
  expect(link?.getAttribute("href")).toBe("/admin/staff/calendar?appointment=appt0001");
});
