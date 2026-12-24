// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Toast, useToast, type ToastAction } from "@/components/ui/toast";
import { useChangeUndo, useStockUndo, type PostedStock } from "@/components/stock/use-stock-undo";
import { withCommerceMessages } from "../support/commerce-intl";

const branchId = "b1" as Id<"branches">;
const movementId = "m1" as Id<"stockMovements">;
const operationId = "op1" as Id<"stockOperations">;
const server = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn() }));
vi.mock("convex/react", () => ({ useConvex: () => server }));

const written: PostedStock = { branchId, kind: "adjust", operationId, lineCount: 1 };
let movement: Record<string, unknown>;
let preview: Record<string, unknown>;
let root: Root;
type Hooks = { undoStock: ReturnType<typeof useStockUndo>; undoChange: ReturnType<typeof useChangeUndo>; toast: ReturnType<typeof useToast> };
let page: Hooks;
const expose = (hooks: Hooks) => { page = hooks; };
const onNeedsCorrection = vi.fn();

function Page({ lead }: { lead: boolean }) {
  const undoStock = useStockUndo({ lead, onNeedsCorrection });
  const undoChange = useChangeUndo();
  const toast = useToast();
  useEffect(() => expose({ undoStock, undoChange, toast }));
  return createElement(Toast, { ...toast });
}
const render = (lead = true) => act(async () => root.render(createElement(Page, { lead })));
const card = () => document.querySelector<HTMLElement>('[data-testid="toast"]')!;
const undoButton = () => [...card().querySelectorAll("button")].find((button) => button.textContent === "Undo");
const show = (action: ToastAction | undefined) => act(async () => page.toast.show("Wrote off 1 Sunscreen · 12 → 11", action));
const tapUndo = () => act(async () => undoButton()!.click());
const refuse = (code: string, message = "Server words.") => new ConvexError({ code, message });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  movement = { kind: "write_off", delta: -1, reversibleQuantity: 1 };
  preview = { available: 1, requiresReconciliation: false, line: { revision: 4 } };
  server.query.mockReset().mockImplementation(async (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref);
    if (name === getFunctionName(api.commerce.stock.getOperation)) return { lines: [{ movementId }] };
    return name === getFunctionName(api.commerce.stock.getMovement) ? movement : preview;
  });
  server.mutation.mockReset().mockResolvedValue({ operationId: "op2", reportId: null });
  onNeedsCorrection.mockReset();
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("offers Undo to leads only, for one adjustment or write-off", async () => {
  expect(page.undoStock(written)?.label).toBe("Undo");
  expect(page.undoStock({ branchId, kind: "write_off", movementIds: [movementId] })?.label).toBe("Undo");
  expect(page.undoStock({ ...written, lineCount: 2 })).toBeUndefined();
  expect(page.undoStock({ branchId, kind: "write_off", movementIds: [movementId, "m2" as Id<"stockMovements">] })).toBeUndefined();
  expect(page.undoStock({ branchId, kind: "write_off", movementIds: [] })).toBeUndefined();
  for (const kind of ["opening", "count", "return", "direct_receipt", "transfer_out", "lot_adjustment"]) expect(page.undoStock({ ...written, kind }), kind).toBeUndefined();
  await render(false);
  expect(page.undoStock(written)).toBeUndefined();
  // The toast still says what posted.
  await show(page.undoStock(written));
  expect(card().textContent).toContain("Wrote off 1 Sunscreen");
  expect(undoButton()).toBeUndefined();
});

it("posts the full reversal at the revision just read, then closes the toast", async () => {
  await show(page.undoStock(written));
  await tapUndo();
  expect(server.mutation).toHaveBeenCalledTimes(1);
  expect(server.mutation.mock.calls[0][1]).toEqual({
    branchId, movementId, quantity: 1, expectedRevision: 4, reason: "Undone right after posting", reasonCode: "correction", operationKey: expect.stringMatching(/^stock-undo:/),
  });
  expect(card().textContent).toBe("");
  expect(onNeedsCorrection).not.toHaveBeenCalled();
});

it("hands a reversal below zero to the page and posts nothing", async () => {
  preview = { ...preview, requiresReconciliation: true };
  await show(page.undoStock(written));
  await tapUndo();
  expect(onNeedsCorrection).toHaveBeenCalledExactlyOnceWith(movementId);
  expect(server.mutation).not.toHaveBeenCalled();
  expect(card().textContent).toBe("");
});

it("says when it was already corrected, and posts nothing", async () => {
  movement = { ...movement, reversibleQuantity: 0 };
  await show(page.undoStock(written));
  await tapUndo();
  expect(card().textContent).toContain("This was already corrected. Nothing was posted.");
  expect(server.mutation).not.toHaveBeenCalled();
});

it.each([
  ["STALE_STOCK_BALANCE", "Stock changed just now. Nothing was undone. Try again.", 2],
  ["STOCK_RESERVED", "Server words.", 1],
])("words a %s refusal in the toast and keeps Undo there", async (code, words, sends) => {
  server.mutation.mockRejectedValue(refuse(code));
  await show(page.undoStock(written));
  await tapUndo();
  expect(card().textContent).toContain(words);
  expect(server.mutation).toHaveBeenCalledTimes(sends);
  server.mutation.mockResolvedValue({ operationId: "op2", reportId: null });
  await tapUndo();
  expect(card().textContent).toBe("");
  const keys = new Set(server.mutation.mock.calls.map(([, args]) => (args as { operationKey: string }).operationKey));
  expect(keys.size).toBe(1);
});

it.each([
  ["already corrected", () => { movement = { ...movement, reversibleQuantity: 0 }; }, "This was already corrected."],
  ["not undoable", () => { movement = { ...movement, kind: "opening" }; }, "can't be undone here"],
  ["not allowed", () => { server.mutation.mockRejectedValue(refuse("STOCK_FORBIDDEN")); }, "Only a stock lead at this branch can undo this."],
])("takes the button away once the answer is final: %s", async (_, arrange, words) => {
  arrange();
  await show(page.undoStock(written));
  await tapUndo();
  expect(card().textContent).toContain(words);
  expect(undoButton()).toBeUndefined();
});

it("keeps Undo after a lost answer", async () => {
  server.mutation.mockRejectedValueOnce(new Error("Lost connection"));
  await show(page.undoStock(written));
  await tapUndo();
  expect(undoButton()).toBeDefined();
});

it.each(["STALE_STOCK_PRODUCT", "STALE_REORDER_POINT", "STOCK_FORBIDDEN"])("puts back a change that posted nothing, and drops the button on %s", async (code) => {
  const restore = vi.fn().mockRejectedValue(refuse(code));
  await show(page.undoChange(restore));
  await tapUndo();
  expect(card().textContent).toContain(code === "STOCK_FORBIDDEN" ? "Only a stock lead" : "Someone changed this since. Nothing was undone.");
  expect(undoButton()).toBeUndefined();
});

it("keeps the button after a failure worth retrying", async () => {
  const restore = vi.fn().mockRejectedValueOnce(new Error("Lost connection")).mockResolvedValueOnce(null);
  await show(page.undoChange(restore));
  await tapUndo();
  await tapUndo();
  expect(card().textContent).toBe("");
});

it("counts a stale restore as done when the old value is already back", async () => {
  const restore = vi.fn().mockRejectedValue(refuse("STALE_REORDER_POINT"));
  const back = vi.fn().mockRejectedValueOnce(new Error("Lost connection")).mockResolvedValueOnce(true);
  await show(page.undoChange(restore, back));
  await tapUndo();
  // The check itself failed: nothing is known yet, so Undo stays.
  expect(undoButton()).toBeDefined();
  await tapUndo();
  expect(card().textContent).toBe("");
});

it("says someone changed it when the check says the old value is not back", async () => {
  await show(page.undoChange(vi.fn().mockRejectedValue(refuse("STALE_STOCK_PRODUCT")), () => false));
  await tapUndo();
  expect(card().textContent).toContain("Someone changed this since.");
  expect(undoButton()).toBeUndefined();
});
