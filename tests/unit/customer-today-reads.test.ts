// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Doc, Id } from "convex/_generated/dataModel";
import { staffAccessFor } from "./admin-shell-convex";

/** What each read was asked, and what it answers for one day: the next day has no answer yet. */
const reads = vi.hoisted(() => ({ asked: [] as { name: string; args: Record<string, unknown> }[], answers: {} as Record<string, unknown> }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: Record<string, unknown> | "skip") => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    reads.asked.push({ name, args });
    return args.seenOn === "2026-12-24" ? undefined : reads.answers[name];
  },
  usePaginatedQuery: (ref: FunctionReference<"query">, args: Record<string, unknown> | "skip") => {
    if (args !== "skip") reads.asked.push({ name: getFunctionName(ref), args });
    return { results: [], status: "Exhausted", loadMore: () => {} };
  },
  useQueries: () => ({}),
  useConvex: () => ({}),
  useMutation: () => vi.fn(),
}));

import { AppointmentAttendeeDialog } from "@/components/admin/AppointmentAttendeeDialog";
import { AppointmentIntakeDetails } from "@/components/admin/AppointmentIntakeDetails";
import { BookingCleanupDialog } from "@/components/admin/BookingCleanupDialog";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider, useStaffAccess } from "@/components/admin/staff-access";
import { useReturnable } from "@/components/checkout/commerce";
import { FinancialHistory } from "@/components/checkout/FinancialHistory";
import type { OrderId } from "@/components/checkout/types";

const EVENING = Date.parse("2026-12-23T23:58:30+07:00");
const VISIT = "visit_1" as Id<"appointments">;
let root: Root;
const show = (child: ReactElement) => act(async () => root.render(child));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const asked = (name: string) => reads.asked.filter((read) => read.name === name).map((read) => read.args);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(EVENING);
  Object.assign(reads, { asked: [], answers: {} });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("searches the attendee again at Bangkok midnight, and yesterday's names go at once", async () => {
  reads.answers["pos/customers:searchCustomers"] = [{ _id: "customer_1", name: "Nicha Sutham", contact: { kind: "phone", last4: "4821" } }];
  await show(createElement(AppointmentAttendeeDialog, { appointment: { _id: VISIT, status: "confirmed", start: EVENING, end: EVENING } as unknown as Doc<"appointments">, onClose: () => {} }));
  const input = document.querySelector<HTMLInputElement>("form input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "nicha");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await wait(1_000);
  expect(asked("pos/customers:searchCustomers").at(-1)).toEqual({ query: "nicha", seenOn: "2026-12-23" });
  expect(document.body.textContent).toContain("Nicha Sutham");
  await wait(90_000);
  expect(asked("pos/customers:searchCustomers").at(-1)).toEqual({ query: "nicha", seenOn: "2026-12-24" });
  expect(document.body.textContent).not.toContain("Nicha Sutham");
});

it("asks a guest's answers again at midnight for someone with their own list, and leaves everyone else's read as it was", async () => {
  const name = "services/intake:appointmentDetails";
  const access = { ...staffAccessFor("manager") } as ReturnType<typeof useStaffAccess>;
  const details = (own: boolean) => createElement(StaffAccessProvider, { access: own ? { ...access, ownList: true } : access }, createElement(AppointmentIntakeDetails, { appointmentId: VISIT, editable: false }));
  await show(details(false));
  await wait(120_000);
  expect(asked(name).length).toBeGreaterThan(0);
  expect(asked(name).every((args) => JSON.stringify(args) === JSON.stringify({ appointmentId: VISIT }))).toBe(true);

  vi.setSystemTime(EVENING);
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await show(details(true));
  expect(asked(name).at(-1)).toEqual({ appointmentId: VISIT, seenOn: "2026-12-23" });
  await wait(120_000);
  expect(asked(name).at(-1)).toEqual({ appointmentId: VISIT, seenOn: "2026-12-24" });
});

it("asks for a bill, its corrected customers and the stays to clean up again at midnight, for someone with their own list only", async () => {
  const access = { ...staffAccessFor("manager") } as ReturnType<typeof useStaffAccess>, orderId = "order_1" as OrderId;
  const expected = { "pos/orders:getOrder": { orderId }, "pos/orderHistoryPages:corrections": { orderId }, "bookings/admin:listCleanupCandidates": { olderThanDays: 7 } };
  const Bill = () => { useReturnable(orderId); return null; };
  const screens = (own: boolean) => createElement(StaffAccessProvider, { access: own ? { ...access, ownList: true } : access },
    createElement(ConfirmProvider, null, createElement(Bill), createElement(FinancialHistory, { orderId }), createElement(BookingCleanupDialog, { properties: [], onClose: () => {} })));
  for (const own of [false, true]) {
    vi.setSystemTime(EVENING);
    reads.asked = [];
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await show(screens(own));
    await act(async () => { for (const details of document.querySelectorAll("details")) { details.open = true; details.dispatchEvent(new Event("toggle")); } });
    await wait(120_000);
    for (const [name, args] of Object.entries(expected)) {
      const days = [...new Set(asked(name).map((read) => read.seenOn))];
      expect([name, own, days]).toEqual([name, own, own ? ["2026-12-23", "2026-12-24"] : [undefined]]);
      expect(asked(name).at(-1)).toMatchObject(args);
    }
  }
});
