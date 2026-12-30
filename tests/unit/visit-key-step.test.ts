// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resortDateTime } from "convex/shared/time";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import KeyStep from "@/components/admin/customer-visit/stay/KeyStep";

const stay = vi.hoisted(() => ({ current: {} as object }));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => args === "skip" || getFunctionName(ref) !== "visits/stay:details" ? undefined : stay.current,
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const props = { visit: { key: "b_1_2027-01-01", booking: "2027-01-01", revision: 0 }, customerId: "c", permissions: ["book"], step: { button: "Hand over key" }, onDone: () => {} } as unknown as ComponentProps<typeof KeyStep>;
const open = async (date: string, time: string, checkIn: string) => {
  vi.setSystemTime(resortDateTime(date, time));
  stay.current = { status: "booked", checkIn, checkOut: "2027-01-03", bookingRevision: 0 };
  await act(async () => root.render(createElement(ConfirmProvider, null, createElement(KeyStep, props))));
};
const asks = () => document.body.textContent!.includes("Why is the check-in early or late?");

// The server's rule: last night's guest needs no reason until 06:00, and nobody does on their own day.
it.each([
  ["2027-01-01", "00:10", "2026-12-31", false],
  ["2027-01-01", "05:59", "2026-12-31", false],
  ["2027-01-01", "06:00", "2026-12-31", true],
  ["2027-01-01", "00:10", "2027-01-01", false],
  ["2027-01-01", "09:00", "2027-01-02", true],
])("on %s at %s, a stay from %s asks why: %s", async (date, time, checkIn, expected) => {
  await open(date, time, checkIn);
  expect(asks()).toBe(expected);
});

it("starts asking at 06:00 on a page left open", async () => {
  await open("2027-01-01", "05:59", "2026-12-31");
  expect(asks()).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60_000); });
  expect(asks()).toBe(true);
});
