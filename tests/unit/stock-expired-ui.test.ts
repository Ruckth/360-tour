// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExpiredLotsCard, type ExpiredLot, type ExpiredLotsReview } from "@/components/stock/ExpiredLotsCard";
import { ExpiredLotsReviewSheet } from "@/components/stock/ExpiredLotsReviewSheet";

const branchId = "branch_1" as Id<"branches">;
const day = 24 * 60 * 60 * 1000;
const mock = vi.hoisted(() => ({
  review: undefined as unknown,
  writeOff: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) =>
    args !== "skip" && getFunctionName(ref) === getFunctionName(api.commerce.stockLots.expiredLotsReview) ? mock.review : undefined,
  useMutation: (ref: FunctionReference<"mutation">) =>
    getFunctionName(ref) === getFunctionName(api.commerce.stockLots.writeOffExpiredLots) ? mock.writeOff : vi.fn(),
}));

const now = Date.now();
const lot = (over: Partial<ExpiredLot>): ExpiredLot => ({
  lotId: "lot_a" as Id<"stockLots">, variantId: "var_a" as Id<"productVariants">, revision: 3,
  productName: "After-sun aloe gel", label: "200 ml", sku: "AG-200", code: "L-0412", unidentified: false,
  expiresAt: now - 13 * day, receivedAt: now - 17 * day, onHand: 6, held: 0, inBins: 0, writable: 6, likelyTypedWrong: true, heldOrderId: undefined,
  ...over,
});
const typo = lot({});
const sunscreen = lot({
  lotId: "lot_b" as Id<"stockLots">, variantId: "var_b" as Id<"productVariants">, revision: 7, productName: "Sunscreen SPF50", label: "50 ml",
  code: "L-0377", expiresAt: now - 5 * day, receivedAt: now - 180 * day, onHand: 2, writable: 2, likelyTypedWrong: false,
});
const review = (lots: ExpiredLot[], canWriteOff = true): ExpiredLotsReview => ({ canWriteOff, more: false, lots });

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, node)));
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim().startsWith(name));
const click = (element: Element | undefined) => act(async () => (element as HTMLElement).click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.review = undefined;
  mock.writeOff = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("expired lots card", () => {
  it("lists the lots for a lead with a Review button and no money anywhere", async () => {
    const onReview = vi.fn();
    await render(createElement(ExpiredLotsCard, { review: review([typo, sunscreen]), onReview }));
    expect(text()).toContain("Expired · 2 lots waiting for a check");
    expect(text()).toContain("Write them off, or fix the date if it was typed wrong.");
    expect(text()).toContain("Likely typed wrong");
    expect(text()).toContain("Held");
    expect(text()).not.toContain("฿");
    await click(button("Review 2 lots"));
    expect(onReview).toHaveBeenCalledOnce();
  });

  it("gives a receiver the list without buttons or the held column", async () => {
    await render(createElement(ExpiredLotsCard, { review: review([typo], false), onReview: vi.fn() }));
    expect(text()).toContain("A stock lead will write them off or fix the date.");
    expect(document.querySelectorAll("button")).toHaveLength(0);
    expect(text()).not.toContain("Held");
  });

  it("keeps a zero tile when nothing has expired", async () => {
    await render(createElement(ExpiredLotsCard, { review: review([]), onReview: vi.fn() }));
    expect(document.querySelector('[data-testid="expired-lots-tile"]')?.textContent).toContain("Nothing waiting for a check");
  });
});

describe("expired lots review sheet", () => {
  const open = () => render(createElement(ExpiredLotsReviewSheet, { branchId, branchName: "Main resort", onClose: vi.fn() }));

  it("ticks every writable lot, follows ticks and the shelf count, then writes off with the reviewed revisions", async () => {
    mock.review = review([typo, sunscreen]);
    mock.writeOff.mockResolvedValue({ operationId: "op_1", units: 8, skipped: [] });
    await open();
    expect(text()).toContain("Arrived");
    expect(text()).not.toContain("Fix date");
    expect(button("Write off 2 lots · 8 units")).toBeDefined();
    await click(document.querySelector('input[aria-label="Write off Sunscreen SPF50 · 50 ml · L-0377"]') ?? undefined);
    expect(button("Write off 1 lot · 6 units")).toBeDefined();
    await click(document.querySelector('input[aria-label="Write off Sunscreen SPF50 · 50 ml · L-0377"]') ?? undefined);
    await click(document.querySelector('button[aria-label="One fewer"]') ?? undefined);
    expect(text()).toContain("1 unit not found. It goes out as Lost, not Expired.");
    await click(button("Write off 2 lots · 8 units"));
    expect(text()).toContain("Write off 8 units?");
    expect(text()).toContain("L-0412 looks typed wrong. Check the box before you write it off.");
    expect(text()).toContain("Made a mistake? A lead can undo a write-off from Activity.");
    await click(button("Write off 8 units"));
    expect(mock.writeOff).toHaveBeenCalledWith(expect.objectContaining({
      branchId, lots: [
        { lotId: typo.lotId, expectedRevision: 3, found: 5 },
        { lotId: sunscreen.lotId, expectedRevision: 7, found: 2 },
      ],
    }));
    mock.review = review([]);
    await open();
    expect(text()).toContain("2 lots written off · 8 units");
    expect(text()).toContain("Nothing else has expired at Main resort.");
  });

  it("explains held and binned units and offers the order", async () => {
    mock.review = review([lot({ ...sunscreen, held: 1, inBins: 0, writable: 1, heldOrderId: "order_1" as Id<"orders"> })]);
    await open();
    expect(text()).toContain("1 unit is held for an order made before the lot expired.");
    const link = [...document.querySelectorAll("a")].find((item) => item.textContent === "Open the order");
    expect(link?.getAttribute("href")).toBe("/admin/checkout?order=order_1");
    expect(button("Write off 1 lot · 1 unit")).toBeDefined();
  });

  it("names the lot that changed and writes nothing", async () => {
    mock.review = review([typo, sunscreen]);
    mock.writeOff.mockRejectedValue(new ConvexError({ code: "STALE_STOCK_LOT", message: "Stock changed.", lotId: sunscreen.lotId }));
    await open();
    await click(button("Write off 2 lots"));
    await click(button("Write off 8 units"));
    expect(text()).toContain("Sunscreen SPF50 · 50 ml · L-0377 changed while you were looking.");
    expect(text()).toContain("Nothing was written off.");
    expect(button("Reload and check again")).toBeDefined();
  });

  it("says when nothing has expired", async () => {
    mock.review = review([]);
    await open();
    expect(text()).toContain("Nothing has expired");
    expect(text()).toContain("Lots show here from midnight on their expiry date.");
  });
});
