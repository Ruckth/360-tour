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
  correct: vi.fn(),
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
    if (name === "bookings/transferChecks:correctAmount") return state.correct;
    throw new Error(`Unexpected mutation ${name}`);
  },
}));

import { TransferChecksView } from "@/components/admin/TransferChecksView";
import { StaffAccessProvider } from "@/components/admin/staff-access";

const NOW = Date.parse("2026-11-14T03:00:00Z"); // 10:00 at the resort (UTC+7)
const row = (patch: Record<string, unknown> = {}) => ({
  checkId: "check1", obligation: "stay", bookingId: "booking1", reference: "MIA-2611", state: "submitted", amountMinor: 2_167_500, currency: "THB",
  bank: "Kasikornbank · 123-4-56789-0", guestName: "Mia", propertyName: "Villa", checkIn: "2026-12-01", checkOut: "2026-12-03",
  bookingRevision: 4, stayChanged: false, stayStillHeld: true, releasesStayAt: null, owedMinor: 2_167_500, createdAt: NOW - 3_600_000,
  submittedAt: NOW - 1_800_000, deadlineAt: NOW + 7_200_000, dueAt: NOW + 7_200_000, closedAt: null, closeReason: null, credit: null,
  receiptNumber: null, postedMinor: null, ...patch,
});
const credit = {
  creditId: "credit1", checkId: "check2", checkReference: "ANN-2611", checkState: "closed", checkAmountMinor: 500_000, guestName: "Ann",
  reference: "FT 2611-0001", amountMinor: 400_000, receivedAt: NOW, note: "Arrived after the window", recordedAt: NOW, recordedBy: "desk@example.com",
};
const queue = (patch: Record<string, unknown> = {}) => ({ waiting: [], notSent: [], recent: [], exceptions: [], offered: true, ...patch });

let root: Root;
let host: HTMLDivElement;
let zone: string | undefined;
const render = (role: "owner" | "manager" | "cashier" = "owner", linked?: string) =>
  act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor(role) }, createElement(TransferChecksView, { linked }))));
const button = (text: string) => [...host.querySelectorAll("button")].find(item => item.textContent === text);
const click = (element: Element | undefined) => act(async () => { (element as HTMLElement).click(); });
const setInput = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
/** Recent is folded, its amounts not on the page until it is opened. */
const recent = () => [...host.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent?.startsWith("Recent"));
const openRecent = () => act(async () => {
  recent()!.open = true;
  recent()!.dispatchEvent(new Event("toggle"));
});
const submit = (form: HTMLFormElement) => act(async () => { form.requestSubmit(); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Staff in another zone still enter resort time.
  zone = process.env.TZ;
  process.env.TZ = "America/New_York";
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  for (const fn of [state.confirm, state.release, state.settle, state.record, state.resolve, state.correct]) fn.mockReset();
  state.confirm.mockResolvedValue(true);
  state.release.mockResolvedValue({ released: true, stayCancelled: false });
  state.settle.mockResolvedValue({ status: "confirmed", orderId: null, receiptNumber: null, replayed: false });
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
  it("says guest bank transfer is off when it is and nothing is left to check (WIRE-1a)", async () => {
    const OFF = "Guest bank transfer is off. Nothing to check.";
    state.queue = queue({ offered: false });
    await render("cashier");
    expect(host.textContent).toContain(OFF);
    // Checks made before it was switched off still show, and can still be confirmed.
    state.queue = queue({ offered: false, waiting: [row()] });
    await render("cashier");
    expect(host.textContent).not.toContain(OFF);
    expect(button("Money found")?.disabled).toBe(false);
  });

  it("gives a till-only cashier a way back to the till; others have the sidebar (WIRE-1a)", async () => {
    state.queue = queue();
    await render("cashier");
    expect(host.querySelector('a[href="/admin/checkout"]')?.textContent).toBe("Back to the till");
    await render("owner");
    expect(host.querySelector('a[href="/admin/checkout"]')).toBeNull();
  });

  it("asks before Not found, naming the guest and amount, and releases with what staff checked", async () => {
    state.queue = queue({ waiting: [row()] });
    await render();
    await click(button("Not found"));
    const searched = host.querySelector<HTMLInputElement>("#searched-check1")!;
    await setInput(searched, "KBank statement 09:00–14:00");
    state.confirm.mockResolvedValueOnce(false);
    await submit(searched.form!);
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "No ฿21,675.00 from Mia on the statement?", destructive: false }));
    expect(state.release).not.toHaveBeenCalled();
    await submit(searched.form!);
    expect(state.release).toHaveBeenCalledWith({ checkId: "check1", note: "KBank statement 09:00–14:00" });
    expect(host.textContent).toContain("Closed. Mia’s stay keeps its dates.");
  });

  it("decides at the click whether closing cancels the stay, and reports what the server did", async () => {
    // The hold ends an hour after the list loaded; nothing re-renders the list before the click.
    state.queue = queue({ notSent: [row({ state: "reserved", submittedAt: null, deadlineAt: null, releasesStayAt: NOW + 3_600_000 })] });
    await render();
    vi.mocked(Date.now).mockReturnValue(NOW + 2 * 3_600_000);
    state.release.mockResolvedValueOnce({ released: true, stayCancelled: true });
    await click(button("Close"));
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: "Close Mia’s unsent transfer?", destructive: true, description: expect.stringContaining("cancels the stay and frees its dates"),
    }));
    expect(state.release).toHaveBeenCalledWith({ checkId: "check1" });
    expect(host.textContent).toContain("Closed. Mia’s date hold had ended, so the stay was cancelled and its dates freed.");
  });

  it("shows the server outcome when it differs from the warning, and shows refusals", async () => {
    state.queue = queue({ notSent: [row({ state: "reserved", submittedAt: null, deadlineAt: null, releasesStayAt: NOW + 3_600_000 })] });
    await render();
    state.release.mockResolvedValueOnce({ released: true, stayCancelled: true });
    await click(button("Close"));
    expect(state.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ destructive: false, description: expect.stringContaining("keeps its dates") }));
    expect(host.textContent).toContain("so the stay was cancelled and its dates freed");
    state.release.mockRejectedValueOnce(Object.assign(new Error("refused"), { data: "Transfer check not found." }));
    await click(button("Close"));
    expect(host.textContent).toContain("Transfer check not found.");
  });

  it("warns when a card refund changed what the stay owes, and drops 'record the money' on unsent rows", async () => {
    state.queue = queue({
      waiting: [row({ owedMinor: 2_067_500 })],
      notSent: [row({ checkId: "check2", state: "reserved", submittedAt: null, deadlineAt: null, owedMinor: 2_067_500 })],
    });
    await render();
    const lists = host.querySelectorAll("ul");
    expect(lists[0]!.textContent).toContain("The stay now owes ฿20,675.00 after a card refund");
    expect(lists[0]!.textContent).toContain("Close it and record the money to resolve.");
    expect(lists[1]!.textContent).toContain("The stay now owes ฿20,675.00 after a card refund");
    expect(lists[1]!.textContent).not.toContain("record the money");
    expect(lists[1]!.textContent).toContain("I've sent it");
  });

  it("takes the arrival time in resort time and posts a stay's transfer to the stay", async () => {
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
    expect(host.textContent).toContain("Posts ฿21,675.00 to the stay as a bank transfer.");
    expect(host.textContent).toContain("Paid. Posted to the stay.");
  });

  it("records another amount as it arrived: part paid with what is left, or the extra to resolve, and the button names it", async () => {
    state.queue = queue({ waiting: [row()] });
    await render();
    await click(button("Money found"));
    await setInput(host.querySelector<HTMLInputElement>("#credit-check1")!, "FT 2611-1403-0001");
    const amount = host.querySelector<HTMLInputElement>("#amount-check1")!;
    await setInput(amount, "21000");
    expect(host.textContent).toContain("฿675.00 less than asked. The stay is part paid and keeps its dates; ฿675.00 is left to pay.");
    expect(button("Record ฿21,000.00 as part paid")?.disabled).toBe(false);
    expect(button("Confirm payment")).toBeUndefined();
    await submit(amount.form!);
    expect(state.settle).toHaveBeenLastCalledWith(expect.objectContaining({ amountMinor: 2_100_000, otherAmount: true }));
    expect(host.textContent).toContain("Part paid. ฿675.00 is left to pay.");
    await setInput(amount, "22,000");
    expect(host.textContent).toContain("฿325.00 more than asked. The stay is paid; the extra ฿325.00 goes to Money to resolve.");
    expect(button("Record ฿22,000.00")).toBeDefined();
    // Half typed or empty: nothing to record yet.
    await setInput(amount, "");
    expect(button("Confirm payment")?.disabled).toBe(true);
  });

  it("keeps a bill's transfer exact, and says what to do with another amount", async () => {
    state.queue = queue({ waiting: [row({ obligation: "order", bookingId: null, orderId: "order1" })] });
    await render();
    await click(button("Money found"));
    await setInput(host.querySelector<HTMLInputElement>("#credit-check1")!, "FT 2611-1403-0001");
    await setInput(host.querySelector<HTMLInputElement>("#amount-check1")!, "21000");
    expect(host.textContent).toContain("A bill needs the exact amount. Press Not found, then record this money under Recent.");
    expect(button("Confirm and issue receipt")?.disabled).toBe(true);
  });

  it("says how long a sent transfer waits, marks one over a day, and opens on the one a link names", async () => {
    const DAY = 86_400_000;
    state.queue = queue({ waiting: [row({ submittedAt: NOW - 2 * DAY - 3_600_000 }), row({ checkId: "check2", submittedAt: NOW - 3 * 3_600_000 })] });
    await render("owner", "check2");
    const [old, fresh] = [...host.querySelectorAll("[data-check]")];
    expect(old!.textContent).toContain("waiting 2 days");
    expect(old!.querySelector("[data-waits-long]")).not.toBeNull();
    // No clock closes it, so no time to check by.
    expect(old!.textContent).not.toContain("check by");
    expect(fresh!.textContent).toContain("waiting 3 hours");
    expect(fresh!.querySelector("[data-waits-long]")).toBeNull();
    expect([old!.hasAttribute("data-linked"), fresh!.hasAttribute("data-linked")]).toEqual([false, true]);
    await render("owner", "check9");
    expect(host.textContent).toContain("This transfer is answered. See Recent.");
  });

  it("shows a part paid stay with what is left now", async () => {
    state.queue = queue({ recent: [row({ state: "confirmed", closedAt: NOW, owedMinor: 67_500, postedMinor: 2_100_000, credit: { reference: "FT 1", amountMinor: 2_100_000, receivedAt: NOW, recordedAt: NOW, recordedBy: "desk@example.com" } })] });
    await render();
    await openRecent();
    expect(host.textContent).toContain("Part paid ฿21,000.00 · ฿675.00 left");
  });

  it("puts a wrong amount right for who approves refunds, saying first what will happen", async () => {
    const wrong = { state: "confirmed", closedAt: NOW, postedMinor: 2_000_000, owedMinor: 167_500, credit: { reference: "FT 2611-0001", amountMinor: 2_000_000, receivedAt: NOW, recordedAt: NOW, recordedBy: "desk@example.com" } };
    state.queue = queue({ recent: [row(wrong)] });
    state.correct.mockResolvedValue({ replayed: false });
    await render("manager");
    await openRecent();
    await click(button("Correct amount"));
    const amount = host.querySelector<HTMLInputElement>("#correct-check1")!;
    await setInput(amount, "20000");
    expect(host.textContent).toContain("already recorded");
    await setInput(amount, "30000");
    expect(host.textContent).toContain("the extra ฿8,325.00 goes to Money to resolve");
    await setInput(amount, "2000");
    expect(host.textContent).toContain("฿19,675.00 is left to pay.");
    expect(host.textContent).toContain("The payment of ฿20,000.00 is cancelled and stays in the history.");
    await setInput(host.querySelector<HTMLInputElement>("#why-check1")!, "One zero too many");
    expect(button("Correct to ฿2,000.00")?.disabled).toBe(false);
    await submit(amount.form!);
    expect(state.correct).toHaveBeenCalledWith({ checkId: "check1", expectedBookingRevision: 4, amountMinor: 200_000, reason: "One zero too many" });
    expect(host.textContent).toContain("Corrected to ฿2,000.00. ฿19,675.00 is left to pay.");
  });

  it("sends a cashier who typed it wrong to a manager, with the reference to find it by", async () => {
    state.queue = queue({ recent: [row({ state: "confirmed", closedAt: NOW, postedMinor: 2_000_000, owedMinor: 167_500, credit: { reference: "FT 2611-0001", amountMinor: 2_000_000, receivedAt: NOW, recordedAt: NOW, recordedBy: "desk@example.com" } })] });
    await render("cashier");
    await openRecent();
    await click(button("Correct amount"));
    expect(host.textContent).toContain("Ask a manager to correct it. The bank reference is FT 2611-0001.");
    expect(host.querySelector("#correct-check1")).toBeNull();
  });

  it("says when a transfer's payment was cancelled, and offers no correction for a bill or a closed one", async () => {
    state.queue = queue({ recent: [
      row({ state: "confirmed", closedAt: NOW, postedMinor: 0, owedMinor: 2_167_500 }),
      row({ checkId: "bill", obligation: "order", state: "confirmed", closedAt: NOW, receiptNumber: "R-000042" }), row({ checkId: "shut", state: "closed", closeReason: "not_found", closedAt: NOW }),
    ] });
    await render("cashier");
    await openRecent();
    expect(host.textContent).toContain("Payment cancelled");
    expect(host.textContent).not.toContain("Part paid");
    expect([...host.querySelectorAll("button")].map(item => item.textContent)).toEqual(["Correct amount"]);
  });

  it("shows the till receipt when a bill's transfer is confirmed", async () => {
    state.settle.mockResolvedValue({ status: "confirmed", orderId: "order1", receiptNumber: 42, replayed: false });
    state.queue = queue({ waiting: [row({ obligation: "order", bookingId: null, orderId: "order1" })] });
    await render();
    await click(button("Money found"));
    await setInput(host.querySelector<HTMLInputElement>("#credit-check1")!, "FT 2611-1403-0001");
    await submit(host.querySelector<HTMLFormElement>("#credit-check1")!.form!);
    expect(host.textContent).toContain("Paid. Receipt R-000042.");
  });

  it("lets booking staff record extra or unmatched money and resolve it by credit", async () => {
    state.queue = queue({ recent: [row({ state: "confirmed", receiptNumber: "R-000042", closedAt: NOW })], exceptions: [credit] });
    await render();
    await openRecent();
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
    await openRecent();
    expect(host.textContent).toContain("Check window ended");
    expect(button("Money arrived")).toBeUndefined();
    expect(button("Money with no check")).toBeUndefined();
    expect(host.querySelector('input[aria-label="How it was resolved"]')).toBeNull();
  });

  it("shows only the lists that have something, and always the button for money with no check (17)", async () => {
    state.queue = queue();
    await render();
    expect([...host.querySelectorAll("h2")].map(item => item.textContent)).toEqual([]);
    expect(recent()).toBeUndefined();
    expect(host.textContent).toContain("No transfers waiting.");
    expect(button("Money with no check")).toBeDefined();
    state.queue = queue({ waiting: [row()], exceptions: [credit] });
    await render();
    expect([...host.querySelectorAll("h2")].map(item => item.textContent)).toEqual(["To check (1)", "Money to resolve (1)"]);
    expect(host.textContent).not.toContain("No transfers waiting.");
  });

  it("keeps what is typed about money with no check when a colleague's row arrives or goes", async () => {
    state.queue = queue();
    await render();
    await click(button("Money with no check"));
    await setInput(host.querySelector<HTMLInputElement>("#unmatched-credit")!, "FT 2611-0099");
    state.queue = queue({ exceptions: [credit], waiting: [row()] });
    await render();
    expect(host.querySelector<HTMLInputElement>("#unmatched-credit")!.value).toBe("FT 2611-0099");
    state.queue = queue();
    await render();
    expect(host.querySelector<HTMLInputElement>("#unmatched-credit")!.value).toBe("FT 2611-0099");
  });

  it("folds Recent, and opens it by itself after an answer here or for a link to an answered transfer", async () => {
    const answered = row({ checkId: "check7", state: "confirmed", closedAt: NOW, owedMinor: 67_500, postedMinor: 2_100_000 });
    state.queue = queue({ waiting: [row()], recent: [answered] });
    await render();
    expect(recent()!.open).toBe(false);
    expect(recent()!.textContent).toBe("Recent · 1");
    await click(button("Money found"));
    await setInput(host.querySelector<HTMLInputElement>("#credit-check1")!, "FT 2611-1403-0001");
    await submit(host.querySelector<HTMLInputElement>("#credit-check1")!.form!);
    expect(recent()!.open).toBe(true);
    await act(async () => root.render(null));
    await render("owner", "check7");
    expect(host.textContent).toContain("This transfer is answered. See Recent.");
    expect(recent()!.open).toBe(true);
  });

  it("draws the line to look for: the exact amount, the bank, from when, and that the reference may be missing (18)", async () => {
    state.queue = queue({ waiting: [row(), row({ checkId: "check2", obligation: "order", bookingId: null, orderId: "order1", amountMinor: 350_000, owedMinor: 350_000 })] });
    await render();
    const [stay, bill] = [...host.querySelectorAll("[data-check]")].map(item => item.querySelector("[data-statement-line]")!);
    const marked = (line: Element) => [...line.querySelectorAll("mark")].map(item => item.textContent);
    expect(stay!.textContent).toContain("Kasikornbank · 123-4-56789-0");
    // A stay waits until somebody answers, so money from any time after the guest saw the details counts.
    expect(marked(stay!)).toEqual(["14 Nov, 09:00 or later", "฿21,675.00"]);
    expect(stay!.textContent).toContain("No reference, unless the guest typed MIA-2611");
    // A bill takes money until its check window ends.
    expect(marked(bill!)).toEqual(["14 Nov, 09:00 – 12:00", "฿3,500.00"]);
    // The amount stands once in a waiting row.
    expect(host.querySelector("[data-check]")!.textContent!.split("฿21,675.00")).toHaveLength(2);
  });
});
