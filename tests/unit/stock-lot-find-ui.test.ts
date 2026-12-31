// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { resortMidnight } from "convex/shared/time";
import commerce from "../../messages/commerce/en.json";
import { LotFind } from "@/components/stock/StockLotFind";

const branchId = "branch_1" as Id<"branches">;
const mock = vi.hoisted(() => ({ asked: [] as unknown[], result: undefined as unknown }));
vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    mock.asked.push(args);
    return args === "skip" ? undefined : mock.result;
  },
}));

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const type = (value: string) => act(async () => {
  const input = document.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  // Dates below are of 2026, and a date of another year also shows its year.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-01T10:00:00+07:00") });
  mock.asked = [];
  mock.result = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("asks nothing until a code is typed, lists what it finds and hands the pick back", async () => {
  const onPick = vi.fn();
  const lot = { lotId: "lot_a", variantId: "var_a", code: "L-0412", productName: "Aloe gel", label: "200 ml", expiresAt: resortMidnight("2027-03-15"), expired: false, onHand: 6 };
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(LotFind, { branchId, onPick }))));
  await type("   ");
  expect(mock.asked.every((args) => args === "skip")).toBe(true);
  mock.result = { more: true, lots: [lot] };
  await type(" L-04 ");
  expect(mock.asked.at(-1)).toEqual({ branchId, code: "L-04" });
  const row = document.querySelector("li button") as HTMLButtonElement;
  for (const shown of ["L-0412", "Aloe gel · 200 ml", "Expires 15 Mar 2027", "6 on hand"]) expect(row.textContent).toContain(shown);
  expect(document.body.textContent).toContain("More lots match.");
  await act(async () => row.click());
  expect(onPick).toHaveBeenCalledWith(lot);
  expect(document.querySelector("input")!.value).toBe("");
  mock.result = { more: false, lots: [] };
  await type("zz");
  expect(document.querySelector('[role="status"]')!.textContent).toContain("starts with “zz”");
  // Not every match was read, so it can't say there is none, and doesn't say "more" twice.
  mock.result = { more: true, lots: [] };
  await type("L-");
  expect(document.body.textContent).toContain("Too many lots share “L-”");
  expect(document.body.textContent).not.toContain("starts with");
  expect(document.body.textContent).not.toContain("More lots match.");
});
