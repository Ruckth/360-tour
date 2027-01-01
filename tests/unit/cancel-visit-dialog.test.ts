// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Doc } from "convex/_generated/dataModel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CancelAppointmentDialog } from "@/components/admin/CancelAppointmentDialog";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { staffAccessFor } from "./admin-shell-convex";

const mocks = vi.hoisted(() => ({ cancel: vi.fn(), finance: undefined as unknown, heard: undefined as unknown, returning: vi.fn() }));
vi.mock("convex/react", () => ({
  useMutation: () => mocks.cancel,
  useQuery: (ref: FunctionReference<"query">) => getFunctionName(ref) === "services/admin:getAppointmentFinancials" ? mocks.finance : getFunctionName(ref) === "notifications/admin:beforeVisitChange" ? mocks.heard : undefined,
}));
vi.mock("@/components/admin/lazy-return-items", () => ({ LazyReturnItems: (props: object) => { mocks.returning(props); return createElement("p", null, "Return items open"); } }));

const START = Date.parse("2026-11-20T07:00:00Z");
const visit = { _id: "a1", status: "booked", start: START, end: START + 3_600_000, guestName: "Mia", confirmationCode: "SVC-1", price: 540000, currency: "THB", paymentStatus: "paid", amountPaid: 540000, revision: 4 } as unknown as Doc<"appointments">;
const finance = (over: object = {}) => ({ orders: [], payments: [], refunds: [], session: null, revision: 4, money: { gross: 0, refunded: 0, net: 0, owed: 0, surplus: 0, depositDue: 0 }, ...over });
const paid = { money: { gross: 540000, refunded: 0, net: 540000, owed: 0, surplus: 0, depositDue: 0 } };
const splitBill = { orderId: "o1", receiptNumber: "R-7", charged: 540000, refundable: 540000, method: "cash", ways: [{ method: "cash", amount: 300000 }, { method: "card", amount: 240000 }], returnItems: false };

let root: Root;
const onClose = vi.fn();
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === label)!;
const click = (label: string) => act(async () => { expect(button(label), label).toBeTruthy(); button(label).click(); });
const show = (access = staffAccessFor("owner"), appointment = visit) => act(async () => root.render(createElement(StaffAccessProvider, { access }, createElement(ConfirmProvider, null, createElement(CancelAppointmentDialog, { appointment, serviceName: "Thai massage", staffName: "Nok", onClose })))));
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); root = createRoot(document.body.appendChild(document.createElement("div"))); mocks.cancel.mockResolvedValue(null); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("keeps the payment unless staff choose otherwise", async () => {
  mocks.finance = finance({ ...paid, orders: [splitBill] });
  await show();
  expect(text()).toContain("Paid ฿5,400"); expect(text()).toContain("Kept ฿5,400");
  await click("Cancel appointment");
  expect(mocks.cancel).toHaveBeenCalledWith({ appointmentId: "a1", expectedRevision: 4, reason: undefined });
  expect(onClose).toHaveBeenCalledOnce();
});

it("cancels and records a refund for each way it was paid in one save", async () => {
  mocks.finance = finance({ ...paid, orders: [splitBill] });
  await show();
  await click("Record a refund");
  expect(text()).toContain("Goes back ฿5,400 · Cash ฿3,000 · Card ฿2,400");
  expect(button("Cancel & record refund ฿5,400").disabled).toBe(true);
  await click("Guest unwell"); await click("Cancel & record refund ฿5,400");
  const [args] = mocks.cancel.mock.calls[0];
  expect(args).toMatchObject({ appointmentId: "a1", expectedRevision: 4, reason: "Guest unwell", refunds: [
    { orderId: "o1", method: "cash", amount: 300000, currency: "THB", reason: "Guest unwell" }, { orderId: "o1", method: "card", amount: 240000 },
  ] });
  expect(new Set(args.refunds.map((row: { idempotencyKey: string }) => row.idempotencyKey)).size).toBe(2);
});

it("keeps the payment for somebody who does not approve refunds, and says who can give it back", async () => {
  mocks.finance = finance({ ...paid, orders: [splitBill] });
  const access = staffAccessFor("manager");
  await show({ ...access, capabilities: { ...access.capabilities, approve: false } });
  expect(button("Record a refund")).toBeUndefined();
  expect(text()).toContain("Someone who approves refunds can give money back afterwards.");
  await click("Cancel appointment");
  expect(mocks.cancel.mock.calls[0][0]).not.toHaveProperty("refunds");
});

it("sends the same refund again after a lost answer", async () => {
  mocks.finance = finance({ ...paid, orders: [splitBill] });
  mocks.cancel.mockRejectedValueOnce(new Error("Connection lost"));
  await show();
  await click("Record a refund"); await click("Guest unwell"); await click("Cancel & record refund ฿5,400");
  expect(onClose).not.toHaveBeenCalled();
  await click("Cancel & record refund ฿5,400");
  expect(mocks.cancel.mock.calls[1][0]).toEqual(mocks.cancel.mock.calls[0][0]);
});

const session = { packageName: "Thai 5", total: 5, left: 3, orderId: "o9" };
it("says a package session paid, and keeps it used by default", async () => {
  mocks.finance = finance({ session });
  await show();
  expect(text()).toContain("Paid with 1 session of Thai 5"); expect(text()).toContain("3 of 5 left"); expect(text()).not.toContain("Nothing was paid");
  await click("Cancel appointment");
  expect(mocks.returning).not.toHaveBeenCalled(); expect(onClose).toHaveBeenCalledOnce();
});

it("gives the session back on its receipt once the visit is cancelled", async () => {
  mocks.finance = finance({ session });
  await show();
  await click("Give the session back"); expect(text()).toContain("3 left → 4 left");
  expect(text()).toContain("One more step: Return items opens next and gives the session back.");
  await click("Cancel & open Return items");
  expect(mocks.cancel).toHaveBeenCalledOnce(); expect(mocks.cancel.mock.calls[0][0]).not.toHaveProperty("refunds");
  expect(mocks.returning.mock.calls[0][0]).toMatchObject({ orderId: "o9", appointmentId: "a1" });
  expect(onClose).not.toHaveBeenCalled();
});

it("sends a receipt with a package on it to Return items, and only staff with checkout", async () => {
  mocks.finance = finance({ ...paid, orders: [{ ...splitBill, returnItems: true }] });
  await show();
  await click("Return items"); expect(text()).toContain("One more step: Return items opens next and gives back what was paid."); await click("Cancel & open Return items");
  expect(mocks.returning.mock.calls[0][0]).toMatchObject({ orderId: "o1" });
});

it("offers nothing to give back when nothing was paid", async () => {
  mocks.finance = finance();
  await show();
  expect(text()).toContain("Nothing was paid."); expect(button("Record a refund")).toBeUndefined();
});

it("says who is told, and lets staff tell nobody when the booking was a mistake", async () => {
  mocks.finance = finance();
  mocks.heard = { apps: ["whatsapp"], soon: true, held: false, nothing: null, confirmation: false, canSkip: true };
  await show();
  expect(text()).toContain("The guest gets “Appointment cancelled” on WhatsApp, in about 5 minutes.");
  const skip = [...document.querySelectorAll("label")].find((label) => label.textContent === "Don’t tell the guest (made by mistake)")!.querySelector("input")!;
  await act(async () => skip.click());
  expect(text()).toContain("Nothing is sent to the guest.");
  await click("Cancel appointment");
  expect(mocks.cancel).toHaveBeenCalledWith({ appointmentId: "a1", expectedRevision: 4, reason: undefined, tellGuest: false });
  mocks.heard = undefined;
});
