// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changedSince, expectedCash } from "convex/shared/cashCount";
import { staffAccessFor } from "./admin-shell-convex";

const state = vi.hoisted(() => ({ day: undefined as unknown, asked: [] as unknown[], count: vi.fn(), describe: vi.fn(), choose: vi.fn() }));
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => async () => true }));
vi.mock("@/shared/convex/kept-queries", () => ({ useKeptQueryStatus: (_: unknown, args: unknown) => { state.asked.push(args); return { data: args === "skip" ? undefined : state.day, status: "success" }; } }));
vi.mock("convex/react", () => ({ useMutation: (ref: FunctionReference<"mutation">) => getFunctionName(ref) === "pos/cashCounts:count" ? state.count : state.describe }));
vi.mock("@/platform/view-in-address", () => ({ useViewInAddress: (_: string, fallback: string) => [fallback, state.choose] }));

import { CashCountView } from "@/components/admin/cash-count/CashCountView";
import { StaffAccessProvider } from "@/components/admin/staff-access";

let root: Root, host: HTMLDivElement;
type Access = ReturnType<typeof staffAccessFor>;
const show = (access: Access = staffAccessFor("cashier")) => act(async () => root.render(createElement(StaffAccessProvider, { access }, createElement(CashCountView))));
const type = (label: string, value: string) => act(async () => {
  const field = host.querySelector<HTMLInputElement>(`#${CSS.escape([...host.querySelectorAll("label")].find((one) => one.textContent === label)!.htmlFor)}`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const save = () => act(async () => { host.querySelector("form")!.requestSubmit(); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-27T14:00:00Z") });
  state.day = { otherDays: false, start: { amount: 1_000_00, day: "2026-12-26" }, expected: null, counts: [] };
  state.asked = [];
  state.count.mockReset().mockResolvedValue("count1");
  state.choose.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("sends the same amounts again as the same count, and other amounts as another", async () => {
  await show();
  state.count.mockRejectedValue(new Error("Connection lost"));
  await type("Cash in the drawer", "2,500.50");
  await save();
  await save();
  await type("Cash in the drawer", "2500");
  await save();
  const sent = state.count.mock.calls.map(([args]) => args as { day: string; counted: number; float: number; clientKey: string });
  expect(sent.map(({ day, counted, float }) => [day, counted, float])).toEqual([["2026-12-27", 2_500_50, 1_000_00], ["2026-12-27", 2_500_50, 1_000_00], ["2026-12-27", 2_500_00, 1_000_00]]);
  expect(new Set(sent.map((one) => one.clientKey)).size).toBe(2);
  expect(sent[0]!.clientKey).toBe(sent[1]!.clientKey);
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Connection lost");
});

it("does not save an empty drawer as nothing counted", async () => {
  await show();
  await save();
  expect(state.count).not.toHaveBeenCalled();
  // An empty start is no change at all.
  await type("Cash in the drawer", "0");
  await type("Change that was in it at the start of the day", "");
  await save();
  expect(state.count).toHaveBeenCalledWith(expect.objectContaining({ counted: 0, float: 0 }));
});

const past = "It is past midnight.";
it.each((["cashier", "manager"] as const).flatMap((role) => [
  [role, "2026-12-27T23:59:00+07:00", "2026-12-27", false] as const,
  [role, "2026-12-28T00:30:00+07:00", "2026-12-27", true] as const,
  [role, "2026-12-28T05:59:00+07:00", "2026-12-27", true] as const,
  [role, "2026-12-28T06:00:00+07:00", "2026-12-28", false] as const,
]))("opens a %s's page at %s on %s", async (role, now, day, late) => {
  vi.setSystemTime(Date.parse(now));
  state.day = { ...state.day as object, otherDays: role === "manager" };
  await show(staffAccessFor(role));
  expect(state.asked.at(-1)).toEqual({ day });
  expect(host.textContent!.includes(past)).toBe(late);
  await type("Cash in the drawer", "100");
  await save();
  expect(state.count).toHaveBeenCalledWith(expect.objectContaining({ day }));
});

// Saved before 06:00 the page is about that evening anyway; after it, the manager is taken to the day they counted.
it.each([["00:10", false], ["06:10", true]])("keeps a manager on the evening they typed before midnight and saved at %s", async (time, taken) => {
  state.day = { ...state.day as object, otherDays: true };
  await show(staffAccessFor("manager"));
  await type("Cash in the drawer", "100");
  vi.setSystemTime(Date.parse(`2026-12-28T${time}:00+07:00`));
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(host.textContent).toContain(past);
  await save();
  expect(state.count).toHaveBeenCalledWith(expect.objectContaining({ day: "2026-12-27" }));
  expect(state.choose.mock.calls).toEqual(taken ? [["2026-12-27"]] : []);
});

it("asks nothing for somebody of another branch", async () => {
  const access = staffAccessFor("cashier");
  await show({ ...access, companyScope: false, branches: access.branches.map((branch) => ({ ...branch, key: "town" as typeof branch.key })) });
  expect(new Set(state.asked)).toEqual(new Set(["skip"]));
  expect(host.textContent).toContain("people who work at the resort");
});

it("works out what is expected and what changed", () => {
  const then = [{ method: "cash" as const, in: 500, out: 100 }, { method: "card" as const, in: 900, out: 0 }];
  expect(expectedCash({ float: 50, methods: then })).toBe(450);
  expect(expectedCash({ float: 50, methods: [] })).toBe(50);
  // A bill recorded in error comes off again; card is as it was.
  expect(changedSince(then, [{ method: "card", in: 900, out: 0 }, { method: "promptpay", in: 70, out: 0 }])).toEqual([{ method: "cash", in: -500, out: -100 }, { method: "promptpay", in: 70, out: 0 }]);
});
