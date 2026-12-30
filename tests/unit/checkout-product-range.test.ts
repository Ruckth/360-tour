// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import CheckoutProducts from "@/components/checkout/CheckoutProducts";
import type { Run } from "@/components/checkout/useOrderWrites";
import { IntlProvider } from "use-intl";
import commerceTh from "../../messages/commerce/th.json";

const calls = vi.hoisted(() => ({ add: vi.fn(), results: vi.fn(), asked: vi.fn(), waiting: "" }));

vi.mock("convex/react", () => ({
  useQueries: () => ({}),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: { search?: string }) => {
    const products = getFunctionName(ref) === getFunctionName(api.pos.retail.browse);
    if (products) calls.asked(args.search);
    const waiting = products && !!calls.waiting && args.search === calls.waiting;
    return { results: products && !waiting ? calls.results() : [], status: waiting ? "LoadingFirstPage" : "Exhausted", loadMore: vi.fn() };
  },
  useMutation: () => calls.add,
}));

let root: Root;
let host: HTMLDivElement;

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  calls.add.mockReset();
  calls.results.mockReset();
  calls.asked.mockReset();
  calls.waiting = "";
});

async function mountProducts(at: string) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(at));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const variant = {
    variantId: "variant_1", productName: "Tea", label: "Tea", price: 10000, onHand: 8,
    rangedPrice: { minimum: 10000, maximum: 15000, deposit: 3000, conditions: "ราคาขึ้นอยู่กับบรรจุภัณฑ์" },
  };
  calls.results.mockReturnValue([variant]);
  const run: Run = async task => { await task(undefined, {}); return true; };
  const intl = { locale: "th", messages: commerceTh, children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;
  const render = () => act(async () => root.render(createElement(IntlProvider, intl,
    createElement(CheckoutProducts, { branches: [{ branchId: "branch_1" as Id<"branches">, name: "สมุย" }], busy: false, run, onOpenOrder: async () => true }),
  )));
  const input = (type: string) => host.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;
  const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const acknowledge = () => act(async () => input("checkbox").click());
  const update = (type: string, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(type), value);
    input(type).dispatchEvent(new Event("input", { bubbles: true }));
    input(type).dispatchEvent(new Event("change", { bubbles: true }));
  });
  await render();
  return { input, submit, acknowledge, update, render, variant };
}

it("shows Thai deposit and conditions, and clears approval after any change or return to prior inputs", async () => {
  const { input, submit, acknowledge, update, render, variant } = await mountProducts("2026-12-03T18:00:00Z");
  expect(host.textContent).toContain("ราคาขึ้นอยู่กับบรรจุภัณฑ์");
  expect(host.textContent).toContain("เงินมัดจำที่ต้องจ่ายตอนนี้ ฿30 × 1 = ฿30");
  expect(host.textContent).toContain("คืนเงินมัดจำเต็มจำนวนเมื่อยกเลิก");
  expect(submit().disabled).toBe(true);

  for (const invalid of ["2026-12-03", "2027-03-04"]) {
    await update("date", invalid);
    await acknowledge();
    expect(submit().disabled).toBe(true);
    await act(async () => submit().click());
    expect(calls.add).not.toHaveBeenCalled();
  }
  expect(input("date").min).toBe("2026-12-04");
  expect(input("date").max).toBe("2027-03-03");
  for (const allowed of [input("date").min, input("date").max]) {
    await update("date", allowed);
    await acknowledge();
    expect(submit().disabled).toBe(false);
  }

  await update("date", "2026-12-15");
  await acknowledge();
  expect(submit().disabled).toBe(false);

  await update("number", "2");
  expect(host.textContent).toContain("฿30 × 2 = ฿60");
  expect(input("checkbox").checked).toBe(false);
  expect(submit().disabled).toBe(true);
  await update("number", "1");
  expect(submit().disabled).toBe(true);

  await acknowledge();
  await update("date", "2026-12-16");
  expect(input("checkbox").checked).toBe(false);
  expect(submit().disabled).toBe(true);
  await acknowledge();

  const updated = { ...variant.rangedPrice, conditions: "ราคาขึ้นอยู่กับชนิดกล่อง" };
  calls.results.mockReturnValue([{ ...variant, rangedPrice: updated }]);
  await render();
  expect(host.textContent).toContain(updated.conditions);
  expect(input("checkbox").checked).toBe(false);
  expect(submit().disabled).toBe(true);
  expect(calls.add).not.toHaveBeenCalled();

  await acknowledge();
  await act(async () => submit().click());
  expect(calls.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    quantity: 1, pickupBy: Date.parse("2026-12-16T23:59:59+07:00"), acceptedRange: updated,
  }));
});

it("changes the eligible pickup days at 23:59:59 Bangkok and refreshes when the tab wakes", async () => {
  const { input, submit, update, acknowledge } = await mountProducts("2026-12-04T16:59:58.998Z");
  await update("date", "2026-12-04");
  await acknowledge();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(submit().disabled).toBe(false);
  expect(input("date").max).toBe("2027-03-03");

  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(submit().disabled).toBe(true);
  expect(input("date").getAttribute("aria-invalid")).toBe("true");
  expect(input("date").min).toBe("2026-12-05");
  expect(input("date").max).toBe("2027-03-04");
  await act(async () => submit().click());
  expect(calls.add).not.toHaveBeenCalled();

  vi.setSystemTime(new Date("2026-12-07T03:00:00Z"));
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(input("date").min).toBe("2026-12-07");
  expect(input("date").max).toBe("2027-03-06");
});

it("finishes a product addition that stayed pending across the cutoff", async () => {
  const { input, submit, update, acknowledge } = await mountProducts("2026-12-04T16:59:58.999Z");
  await update("date", "2026-12-04");
  await acknowledge();
  let confirm!: () => void;
  calls.add.mockReturnValue(new Promise<void>(resolve => { confirm = resolve; }));
  await act(async () => submit().click());
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(input("date").min).toBe("2026-12-05");
  await act(async () => { confirm(); });
  expect(input("checkbox").checked).toBe(false);
  expect(calls.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    pickupBy: Date.parse("2026-12-04T23:59:59+07:00"),
  }));
});

it("keeps the products on screen while a search loads, and asks once, 200 ms after the last key", async () => {
  const { update, render, variant } = await mountProducts("2026-12-03T18:00:00Z");
  calls.waiting = "ginger";
  calls.asked.mockClear();
  for (const typed of ["g", "gin", "ginger"]) {
    await update("search", typed);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  }
  expect(new Set(calls.asked.mock.calls.flat())).toEqual(new Set([""]));
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(calls.asked).toHaveBeenLastCalledWith("ginger");
  expect(host.textContent).toContain("Tea");
  expect(host.querySelector("[aria-busy=true]")).toBeTruthy();

  calls.waiting = "";
  calls.results.mockReturnValue([{ ...variant, variantId: "variant_2", productName: "Ginger", label: "Ginger" }]);
  await render();
  expect(host.textContent).toContain("Ginger");
  expect(host.textContent).not.toContain("Tea");
  expect(host.querySelector("[aria-busy=true]")).toBeNull();

  // Emptying the field shows everything again without the wait.
  await update("search", "");
  expect(calls.asked).toHaveBeenLastCalledWith("");
});
