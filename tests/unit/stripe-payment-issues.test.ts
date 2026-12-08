// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ issues: undefined as unknown, resolve: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: () => state.issues,
  useMutation: () => state.resolve,
}));
import { StripePaymentIssues } from "@/components/admin/StripePaymentIssues";

const row = (patch: Record<string, unknown>) => ({
  id: "row", kind: "refund_failed", state: "review", bookingId: "b1", objectId: "pyr_1", paymentIntentId: "pi_1", amountMinor: 5000, currency: "thb",
  tender: "promptpay", receivedAt: Date.parse("2026-12-07T03:00:00Z"), nextCheckAt: null, note: null, countedInLedger: null, ...patch,
});

let root: Root;
let host: HTMLDivElement;
const render = () => act(async () => root.render(createElement(StripePaymentIssues)));
const section = (title: string) => [...host.querySelectorAll("h3")].find((h) => h.textContent === title)!.parentElement!;
const typeNote = async (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.resolve.mockReset().mockResolvedValue(null);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("StripePaymentIssues (W1a-2)", () => {
  it("splits what needs staff from what Stripe is still working on, and says once when a refund is already counted", async () => {
    const counted = "Stripe could not send this refund of ฿50.00; the money is back in the Stripe balance, but the stay already counts ฿50.00 as refunded.";
    state.issues = {
      review: [row({ id: "failed", countedInLedger: 5000, note: counted })],
      waiting: [
        row({ id: "pending", kind: "refund_pending", state: "waiting", objectId: "pyr_2", amountMinor: 2000, nextCheckAt: Date.now() + 86_400_000 }),
        row({ id: "stale", kind: "refund_requires_action", state: "waiting", objectId: "pyr_3", amountMinor: 1000, nextCheckAt: Date.now() - 1000 }),
      ],
    };
    await render();
    const needs = section("Needs you");
    expect(needs.textContent).toContain("Refund failed");
    expect(needs.textContent).toContain("Thai QR");
    expect(needs.textContent).toContain("฿50.00");
    // The note says it; the row does not repeat it.
    expect(needs.textContent?.split("already counts")).toHaveLength(2);
    const waiting = section("Waiting for Stripe");
    expect(waiting.querySelectorAll("li")).toHaveLength(2);
    // Only the one past its check date can be closed.
    expect(waiting.querySelectorAll("button")).toHaveLength(1);
    expect(waiting.textContent).toContain("Stripe has not reported back by its expected date");
  });

  it("needs a note before Mark done, and shows the refusal instead of closing", async () => {
    state.issues = { review: [row({})], waiting: [] };
    await render();
    const done = [...host.querySelectorAll("button")].find((b) => b.textContent === "Mark done")!;
    expect(done.disabled).toBe(true);
    await typeNote(host.querySelector<HTMLInputElement>('input[aria-label="What you did"]')!, "Refunded by bank transfer");
    expect(done.disabled).toBe(false);
    state.resolve.mockRejectedValueOnce(Object.assign(new Error("refused"), { data: "This issue was already closed." }));
    await act(async () => { done.click(); });
    expect(state.resolve).toHaveBeenCalledWith({ id: "row", note: "Refunded by bank transfer" });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This issue was already closed.");
  });

  it("stays off the Hotel bookings page while loading or with nothing to show, and says plainly when one list is empty", async () => {
    state.issues = undefined;
    await render();
    expect(host.innerHTML).toBe("");
    state.issues = { review: [], waiting: [] };
    await render();
    expect(host.innerHTML).toBe("");
    state.issues = { review: [row({})], waiting: [] };
    await render();
    expect(host.textContent).toContain("Nothing waiting.");
    state.issues = { review: [], waiting: [row({ kind: "refund_pending", state: "waiting", nextCheckAt: Date.now() + 86_400_000 })] };
    await render();
    expect(host.textContent).toContain("Nothing to check.");
  });

  it("promotes a waiting row to overdue once useNow() ticks past nextCheckAt", async () => {
    vi.useFakeTimers();
    const start = Date.parse("2026-12-07T04:00:00Z");
    vi.setSystemTime(start);
    state.issues = {
      review: [],
      waiting: [row({ id: "soon", kind: "refund_pending", state: "waiting", objectId: "pyr_soon", nextCheckAt: start + 30_000 })],
    };
    await render();
    const waiting = () => section("Waiting for Stripe");
    expect(waiting().querySelectorAll("button")).toHaveLength(0);
    expect(waiting().textContent).not.toContain("Stripe has not reported back by its expected date");

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(waiting().querySelectorAll("button")).toHaveLength(1);
    expect(waiting().textContent).toContain("Stripe has not reported back by its expected date");
  });
});
