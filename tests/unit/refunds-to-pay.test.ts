// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RefundsToPay } from "@/components/checkout/RefundsToPay";
import { dueSoon, type RefundToPay } from "@/components/checkout/refunds-to-pay";

const mocks = vi.hoisted(() => ({ list: undefined as unknown, opened: vi.fn() }));
vi.mock("@/shared/convex/use-query-status", () => ({ useQueryStatus: () => ({ data: mocks.list }) }));
vi.mock("@/components/admin/lazy-return-items", () => ({ LazyReturnItems: (props: object) => { mocks.opened(props); return null; } }));

const DAY = 86_400_000;
const row = (id: string, amount: number, dueAt: number, method = "card") => ({ returnId: id, orderId: `order-${id}`, title: `Order #${id}`, receiptNumber: 1, amount, methods: [{ method, amount }], dueAt }) as unknown as RefundToPay;
let root: Root;
const onClose = vi.fn();
const show = (open = false) => act(async () => root.render(createElement(RefundsToPay, { open, onClose })));
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); root = createRoot(document.body.appendChild(document.createElement("div"))); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("takes no room while nobody waits for money", async () => {
  mocks.list = { rows: [], more: false };
  await show();
  expect(document.body.textContent).toBe("");
});

it("lists what is still to pay and opens that receipt's payout", async () => {
  mocks.list = { rows: [row("1", 240000, Date.now() - DAY), row("2", 100000, Date.now() + 5 * DAY, "cash")], more: false };
  await show();
  const line = document.querySelector<HTMLButtonElement>("[data-refunds-to-pay]")!;
  expect(line.textContent).toBe("Refunds to pay: 2 · ฿3,400");
  await act(async () => line.click());
  await vi.waitFor(() => expect(document.querySelector("[role=dialog]")).not.toBeNull());
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button')];
  expect(rows.map((item) => item.textContent)).toEqual([expect.stringMatching(/^฿2,400 CardOrder #1Late · /), expect.stringMatching(/^฿1,000 CashOrder #2By /)]);
  await act(async () => rows[0].click());
  expect(mocks.opened.mock.lastCall![0]).toMatchObject({ orderId: "order-1" });
});

it("opens from Today's link, and says so when the last one was just paid", async () => {
  mocks.list = { rows: [], more: false };
  await show(true);
  await vi.waitFor(() => expect(document.querySelector("[role=dialog]")).not.toBeNull());
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("Nothing is waiting.");
});

it("tells Today only what is late or due within two days", () => {
  const now = Date.now();
  expect(dueSoon([row("late", 1, now - DAY), row("soon", 1, now + DAY), row("later", 1, now + 3 * DAY)], now).map((item) => item.returnId)).toEqual(["late", "soon"]);
});
