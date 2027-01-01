// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OrderId, OrderView } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { OrdersBrowser } from "@/components/checkout/OrderStrip";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

/*
 * K6: items come before their history, the customer is named once beside the catalog, and every
 * existing line edit stays. K8: Discard (confirmed) and Restore… (reviewed) sit beside each row.
 */

let root: Root;
/** The order the checkout is showing, read the way the screen reads it. */
const read: { view?: OrderView | null } = {};
const saved = "fxbill000002" as OrderId;
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
async function run<T>(promise: Promise<T>) { await tick(); return await promise; }
const press = (el: Element | null | undefined) => act(async () => { expect(el).toBeTruthy(); (el as HTMLElement).click(); });
const within = (scope: ParentNode, text: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === text);
const type = (el: HTMLInputElement | HTMLTextAreaElement | null, value: string) => act(async () => {
  expect(el).toBeTruthy();
  Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el!.dispatchEvent(new Event("input", { bubbles: true }));
});
const provide = (backend: CheckoutFixture, ...children: ReturnType<typeof createElement>[]) =>
  createElement(FixtureProvider, { backend }, ...children);

function Checkout({ start }: { start: OrderId | null }) {
  const [orderId, setOrderId] = useState<OrderId | null>(start);
  const view = useQuery(api.pos.orders.getOrder, orderId ? { orderId } : "skip");
  useEffect(() => { read.view = view; });
  return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: () => {} });
}
const showCheckout = (backend: CheckoutFixture, start: OrderId | null) => act(async () => root.render(provide(backend, createElement(Checkout, { start }))));
const panel = () => document.querySelector<HTMLElement>('aside[aria-label="Order"]')!;
const row = (name: string) => [...panel().querySelectorAll("li")].find(li => li.querySelector("button")?.textContent?.startsWith(name));
const line = (name: string) => read.view!.lines.find(l => l.name === name);
/** Opens the order panel's ⋯ and picks an item. */
async function openMenuItem(label: string) {
  const more = panel().querySelector<HTMLButtonElement>('button[aria-label="More order actions"]')!;
  await act(async () => { more.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); more.click(); });
  await tick();
  await press([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent === label));
}
const historyDetails = (scope: ParentNode) => [...scope.querySelectorAll("details")].find(d => d.querySelector("summary")?.textContent === "History");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("lists items before their history and names the customer once beside the catalog, but keeps it in the phone sheet", async () => {
  const backend = await createFixtureBackend();
  await showCheckout(backend, saved);
  expect(historyDetails(panel())?.open).toBe(false);
  await run(backend.useActions().addItem({ orderId: saved, item: { kind: "extra", name: "Recorded item", price: 1000 } }));
  const customer = read.view!.customer!.name;
  const items = panel().querySelector("ul")!;
  expect(items.textContent).toContain("Foot spa 45");
  expect(items.compareDocumentPosition(historyDetails(panel())!) & Node.DOCUMENT_POSITION_FOLLOWING, "history follows the items").toBeTruthy();

  // Beside the catalog the strip's customer button names them; the panel heading does not repeat it.
  expect(document.querySelector(`button[aria-label="Customer: ${customer}. Change customer"]`)).toBeTruthy();
  const subtitle = () => panel().querySelector('[data-testid="order-panel-title"]')!.nextElementSibling!.textContent;
  expect(subtitle()).not.toContain(customer);

  // The phone sheet covers the strip, so its heading keeps the customer.
  await press(document.querySelector('[aria-label$="open the order"]'));
  const sheet = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  expect(sheet.querySelector('[data-testid="order-panel-title"]')!.nextElementSibling!.textContent).toContain(customer);
  const sheetItems = sheet.querySelector("ul")!;
  expect(sheetItems.compareDocumentPosition(historyDetails(sheet)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("keeps every existing line edit, No booking, and Clear order behind its confirmation", async () => {
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const { orderId } = await run(actions.addItem({ item: { kind: "service", serviceId: "fxsvc000001" as Id<"services"> } }));
  await run(actions.addItem({ orderId, item: { kind: "extra", name: "Tea", price: 10000 } }));
  await showCheckout(backend, orderId);
  expect(document.body.textContent).not.toContain("No booking");
  const massage = read.view!.lines[0];
  const listPrice = massage.unitPrice;

  // Therapist: Any or a named person, behind the editor's Schedule row.
  await press(row(massage.name)!.querySelector("button"));
  await press([...row(massage.name)!.querySelectorAll("button")].find(b => b.textContent?.startsWith("Schedule")));
  const chips = () => [...row(massage.name)!.querySelectorAll<HTMLButtonElement>("[role=radio]")];
  const person = chips().find(c => c.getAttribute("aria-label") !== "Any")!;
  // "Nok", or "Nok, Busy till 19:30" at the hours the sample day has them at work.
  const personName = person.getAttribute("aria-label")!.split(",")[0];
  await press(person); await tick();
  expect(line(massage.name)!.staffId).toBeDefined();
  expect(row(massage.name)!.textContent).toContain(personName);
  await press(within(row(massage.name)!, "Any")); await tick();
  expect(line(massage.name)!.staffId).toBeUndefined();

  // Service date and time remain optional; clearing the time keeps the row unscheduled.
  // The calendar's code arrives on its own, after the schedule opens.
  await vi.waitFor(() => expect(row(massage.name)!.querySelector('button[aria-label="Service date"]')).toBeTruthy(), { timeout: 10_000 });
  await type(row(massage.name)!.querySelector<HTMLInputElement>('input[aria-label="Service time"]'), "15:30"); await tick();
  expect(line(massage.name)!.schedule).toEqual({ time: "15:30" });
  await press(row(massage.name)!.querySelector('button[aria-label="Clear service time"]')); await tick();
  expect(line(massage.name)!.schedule).toEqual({});

  // Percent discount, typed as one value, then removal.
  await type(row(massage.name)!.querySelector<HTMLInputElement>('input[aria-label="Discount"]'), "10%");
  await press([...row(massage.name)!.querySelectorAll("button")].find(b => b.textContent?.startsWith("Apply 10% ("))); await tick();
  expect(line(massage.name)!.discount).toEqual({ type: "percent", value: 1000 });
  expect(line(massage.name)!.net).toBe(Math.round(listPrice * 0.9 * 100) / 100);
  await press(within(row(massage.name)!, "Remove")); await tick();
  expect(line(massage.name)!.discount).toBeUndefined();
  // Removing it is saved work, so leaving the row must not ask about unsaved changes.
  expect(row(massage.name)!.querySelector<HTMLInputElement>('input[aria-label="Discount"]')!.value).toBe("");

  // A zero custom price is still a custom price: editable and restorable.
  await press(within(row(massage.name)!, `Price ฿${(listPrice / 100).toLocaleString("en-US")}`));
  await type(row(massage.name)!.querySelector<HTMLInputElement>('input[id^="price-"]'), "0");
  await type(row(massage.name)!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reason for the price change"]'), "Complimentary");
  await press(within(row(massage.name)!, "Apply price")); await tick();
  expect(line(massage.name)!.priceOverride).toMatchObject({ price: 0, note: "Complimentary" });
  expect(line(massage.name)!.net).toBe(0);
  await press(within(row(massage.name)!, "Edit"));
  expect(row(massage.name)!.querySelector<HTMLInputElement>('input[id^="price-"]')!.value).toBe("0");
  await press(within(row(massage.name)!, "Cancel"));
  expect(document.querySelector('[role="alertdialog"]'), "nothing is unsaved").toBeNull();
  await press(within(row(massage.name)!, "Restore")); await tick();
  expect(line(massage.name)!.priceOverride).toBeUndefined();
  expect(line(massage.name)!.net).toBe(listPrice);

  // Quantity steps and item removal.
  await press(row("Tea")!.querySelector('button[aria-label="One more"]')); await tick();
  expect(line("Tea")!.qty).toBe(2);
  await press(row("Tea")!.querySelector('button[aria-label="One less"]')); await tick();
  expect(line("Tea")!.qty).toBe(1);
  await press(row("Tea")!.querySelector("button"));
  await press(within(row("Tea")!, "Remove item")); await tick();
  expect(line("Tea")).toBeUndefined();

  // Clear order, in the order's ⋯, asks first; Cancel keeps the items.
  await openMenuItem("Clear order");
  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
  expect(dialog()!.textContent).toContain("Clear this order?");
  await press(within(dialog()!, "Cancel"));
  expect(read.view!.lines).toHaveLength(1);
  await openMenuItem("Clear order");
  await press(within(dialog()!, "Clear order")); await tick();
  expect(read.view!.lines).toHaveLength(0);
  expect(panel().textContent).toContain("Choose an item to add it.");

  // Removed items stay in the history, which still follows the (now empty) list.
  const history = historyDetails(panel())!;
  await act(async () => { history.open = true; history.dispatchEvent(new Event("toggle")); });
  expect(history.textContent).toContain("Item removed");
  expect(history.textContent).toContain("Order cleared");
  expect(history.textContent).toContain("Tea");
});

it("lists unpaid orders without a Discard button and offers Restore… beside each discarded row, reviewed first", async () => {
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  const restore = vi.spyOn(actions, "restoreOrder");
  await act(async () => root.render(provide(backend, createElement(OrdersBrowser, { currentId: saved, onOpen: vi.fn() }))));
  const selected = () => document.querySelector<HTMLButtonElement>('[aria-current="true"]')!;
  // The selected row's name comes first in its button, before its Current badge.
  const title = selected().textContent!.split("Current")[0]!;
  const action = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label} ${title}"]`);
  // Discard lives in the open order's ⋯ now.
  expect(action("Discard")).toBeNull();
  // One target in the row: the link that opens the order.
  expect(selected().closest("li")!.querySelectorAll("button, a")).toHaveLength(1);

  await run(actions.discardOrder({ orderId: saved, expectedRevision: 2, idempotencyKey: "hierarchy-discard" }));
  await press([...document.querySelectorAll("button")].find(b => b.textContent === "Discarded"));
  expect(action("Restore")!.closest("li")).toBe(selected().closest("li"));
  expect(selected().contains(action("Restore"))).toBe(false);
  expect(action("Restore")!.textContent).toBe("Restore…");
  expect(action("Restore")!.className).toContain("min-h-11");

  // Restore… opens the review; leaving it restores nothing.
  await press(action("Restore"));
  const review = document.querySelector<HTMLElement>('section[aria-label="Restore order"]')!;
  expect(review.querySelector("h3")?.textContent).toBe(`Restore ${title}`);
  const groups = [...review.querySelectorAll("h4")];
  expect(groups.map(heading => heading.textContent)).toEqual(["Keep", "Remove"]);
  expect(groups[0].parentElement?.querySelector("ul")?.textContent).toContain("Foot spa 45");
  expect(groups[1].parentElement?.querySelector("p")?.textContent).toBe("No items");
  await press(within(document, "Back to orders"));
  expect(restore).not.toHaveBeenCalled();

  await press(action("Restore"));
  await press(within(document, "Restore order")); await tick();
  expect(restore).toHaveBeenCalledExactlyOnceWith({
    orderId: saved,
    expectedRevision: 3,
    idempotencyKey: expect.any(String),
    removeConflictingRows: false,
    reviewedConflictLineIds: [],
  });
  expect(document.querySelector('[role="status"]')?.textContent).toContain(`${title} restored. Review retained rows`);
});

it('hides History on an untouched empty order and subscribes only when its first recorded change is expanded', async () => {
  const backend = await createFixtureBackend();
  const history = vi.fn();
  backend.override(api.pos.orders.orderHistory, (args, next) => { history(args.orderId); return next(args); });
  const { orderId } = await run(backend.useActions().createOrder({}));
  await showCheckout(backend, orderId);
  expect(historyDetails(panel())).toBeUndefined();
  expect(history).not.toHaveBeenCalled();
  await run(backend.useActions().addItem({ orderId, item: { kind: 'extra', name: 'First tea', price: 5000 } }));
  const details = historyDetails(panel())!;
  expect(details.open).toBe(false);
  expect(history).not.toHaveBeenCalled();
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')); });
  expect(history).toHaveBeenCalledWith(orderId);
  expect(details.textContent).toContain('First tea');
});
