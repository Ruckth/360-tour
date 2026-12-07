// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { staffAccessFor } from "./admin-shell-convex";

const state = vi.hoisted(() => ({
  queue: undefined as unknown,
  confirm: vi.fn(),
  release: vi.fn(),
  settle: vi.fn(),
  record: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => state.confirm }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => (getFunctionName(ref) === "bookings/transferChecks:queue" ? state.queue : undefined),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "bookings/transferChecks:release") return state.release;
    if (name === "pos/commands/settleOrder:settleTransferCheck") return state.settle;
    if (name === "bookings/transferChecks:recordException") return state.record;
    if (name === "bookings/transferChecks:resolveException") return state.resolve;
    throw new Error(`Unexpected mutation ${name}`);
  },
}));

import { TransferChecksView } from "@/components/admin/TransferChecksView";
import { StaffAccessProvider } from "@/components/admin/staff-access";

const NOW = Date.parse("2026-11-14T03:00:00Z"); // 10:00 at the resort (UTC+7)
const row = (patch: Record<string, unknown> = {}) => ({
  checkId: "check1", bookingId: "booking1", reference: "MIA-2611", state: "submitted", amountMinor: 2_167_500, currency: "THB",
  bank: "Kasikornbank · 123-4-56789-0", guestName: "Mia", propertyName: "Villa", checkIn: "2026-12-01", checkOut: "2026-12-03",
  bookingRevision: 4, stayChanged: false, stayStillHeld: true, closingReleasesStay: false, createdAt: NOW - 3_600_000,
  submittedAt: NOW - 1_800_000, deadlineAt: NOW + 7_200_000, dueAt: NOW + 7_200_000, closedAt: null, closeReason: null, credit: null,
  receiptNumber: null, ...patch,
});
const credit = {
  creditId: "credit1", checkId: "check2", checkReference: "ANN-2611", checkState: "closed", checkAmountMinor: 500_000, guestName: "Ann",
  reference: "FT 2611-0001", amountMinor: 400_000, receivedAt: NOW, note: "Arrived after the window", recordedAt: NOW, recordedBy: "desk@example.com",
};
const queue = (patch: Record<string, unknown> = {}) => ({ waiting: [], notSent: [], recent: [], exceptions: [], tillReady: true, ...patch });

let root: Root;
let host: HTMLDivElement;
let zone: string | undefined;
const render = (role: "owner" | "cashier" = "owner") =>
  act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor(role) }, createElement(TransferChecksView))));
const button = (text: string) => [...host.querySelectorAll("button")].find(item => item.textContent === text);
const click = (element: Element | undefined) => act(async () => { (element as HTMLElement).click(); });
const setInput = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const submit = (form: HTMLFormElement) => act(async () => { form.requestSubmit(); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Staff in another zone still enter resort time.
  zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  for (const fn of [state.confirm, state.release, state.settle, state.record, state.resolve]) fn.mockReset();
  state.confirm.mockResolvedValue(true);
  state.release.mockResolvedValue({ released: true });
  state.settle.mockResolvedValue({ status: "confirmed", orderId: "order1", receiptNumber: 42, replayed: false });
  state.record.mockResolvedValue({ recorded: true, creditId: "credit9" });
  state.resolve.mockResolvedValue({ resolved: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("staff guest transfers (W1a)", () => {
  it("asks before Not found, naming the guest and amount, and releases only when confirmed", async () => {
    state.queue = queue({ waiting: [row()] });
    await render();
    state.confirm.mockResolvedValueOnce(false);
    await click(button("Not found"));
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "No ฿21,675.00 from Mia on the statement?", destructive: false }));
    expect(state.release).not.toHaveBeenCalled();
    await click(button("Not found"));
    expect(state.release).toHaveBeenCalledWith({ checkId: "check1" });
  });

  it("warns that closing also cancels the stay once its date hold has ended", async () => {
    state.queue = queue({ notSent: [row({ state: "reserved", submittedAt: null, deadlineAt: null, closingReleasesStay: true })] });
    state.release.mockRejectedValue(Object.assign(new Error("refused"), { data: "Transfer check not found." }));
    await render();
    await click(button("Close"));
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: "Close Mia’s unsent transfer?", destructive: true, description: expect.stringContaining("cancels the stay and frees its dates"),
    }));
    expect(host.textContent).toContain("Transfer check not found.");
  });

  it("takes the arrival time in resort time and shows the till receipt", async () => {
    state.queue = queue({ waiting: [row()] });
    await render();
    await click(button("Money found"));
    const at = host.querySelector<HTMLInputElement>("#at-check1")!;
    expect(at.value).toBe("2026-11-14T10:00");
    await setInput(host.querySelector<HTMLInputElement>("#credit-check1")!, "FT 2611-1403-0001");
    await setInput(at, "2026-11-14T09:30");
    await submit(at.form!);
    expect(state.settle).toHaveBeenCalledWith({
      checkId: "check1", expectedBookingRevision: 4, amountMinor: 2_167_500, creditReference: "FT 2611-1403-0001", receivedAt: Date.parse("2026-11-14T02:30:00Z"),
    });
    expect(host.textContent).toContain("Paid. Receipt R-000042.");
  });

  it("lets booking staff record extra or unmatched money and resolve it by credit", async () => {
    state.queue = queue({ recent: [row({ state: "confirmed", receiptNumber: "R-000042", closedAt: NOW })], exceptions: [credit] });
    await render();
    expect(host.textContent).toContain("the check was for ฿5,000.00");
    await click(button("More money arrived"));
    await click(button("Money with no check"));
    const unmatched = host.querySelector<HTMLInputElement>("#unmatched-credit")!;
    await setInput(unmatched, "FT 2611-0099");
    await setInput(host.querySelector<HTMLInputElement>("#unmatched-amount")!, "1,000.50");
    await setInput(host.querySelector<HTMLInputElement>("#unmatched-note")!, "No booking quoted");
    await submit(unmatched.form!);
    expect(state.record).toHaveBeenCalledWith({ creditReference: "FT 2611-0099", amountMinor: 100_050, receivedAt: NOW, note: "No booking quoted" });
    const resolveNote = host.querySelector<HTMLInputElement>('input[aria-label="How it was resolved"]')!;
    await setInput(resolveNote, "Refunded to the guest");
    await submit(resolveNote.form!);
    expect(state.resolve).toHaveBeenCalledWith({ creditId: "credit1", note: "Refunded to the guest" });
  });

  it("shows cashiers the list without the money-to-resolve actions", async () => {
    state.queue = queue({ recent: [row({ state: "closed", closeReason: "deadline", closedAt: NOW })], exceptions: [credit] });
    await render("cashier");
    expect(host.textContent).toContain("Check window ended");
    expect(button("Money arrived")).toBeUndefined();
    expect(button("Money with no check")).toBeUndefined();
    expect(host.querySelector('input[aria-label="How it was resolved"]')).toBeNull();
  });
});
