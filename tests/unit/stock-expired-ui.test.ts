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
import { LotsBoundary, ExpiredLotsCard, ExpiredLotsSection, type ExpiredLotsReview } from "@/components/stock/ExpiredLotsCard";
import { ExpiredLotsReviewSheet, type ExpiredLot } from "@/components/stock/ExpiredLotsReviewSheet";
import { staffDate } from "@/shared/format/dates";
import { resortMidnight, resortTodayIso } from "convex/shared/time";

const branchId = "branch_1" as Id<"branches">;
const day = 24 * 60 * 60 * 1000;
const mock = vi.hoisted(() => ({
  review: undefined as unknown,
  sheet: undefined as unknown,
  writeOff: null as unknown as ReturnType<typeof vi.fn>,
  preview: undefined as unknown,
  correct: null as unknown as ReturnType<typeof vi.fn>,
}));

// These tests press a sheet's button the moment it opens; the double-tap guard has its own tests.
vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    const value = name === getFunctionName(api.commerce.stockLots.expiredLotsReview) ? mock.review
      : name === getFunctionName(api.commerce.stockLots.expiredLotsToWriteOff) ? mock.sheet
      : name === getFunctionName(api.commerce.stockLots.previewLotCorrection) ? mock.preview : undefined;
    if (value instanceof Error) throw value;
    return value;
  },
  useMutation: (ref: FunctionReference<"mutation">) =>
    getFunctionName(ref) === getFunctionName(api.commerce.stockLots.writeOffExpiredLots) ? mock.writeOff
      : getFunctionName(ref) === getFunctionName(api.commerce.stockLots.correctLot) ? mock.correct : vi.fn(),
}));

vi.mock("@/components/ui/date-picker", async () => {
  const { createElement: element } = await import("react");
  return {
    DatePicker: ({ value, onValueChange, ...props }: { id?: string; value?: string; onValueChange?: (value: string) => void; "aria-invalid"?: boolean; "aria-describedby"?: string }) =>
      element("input", { ...props, value: value ?? "", onChange: (event: { target: { value: string } }) => onValueChange?.(event.target.value) }),
  };
});

const now = Date.now();
const lot = (over: Partial<ExpiredLot>): ExpiredLot => ({
  lotId: "lot_a" as Id<"stockLots">, variantId: "var_a" as Id<"productVariants">, revision: 3,
  productName: "After-sun aloe gel", label: "200 ml", code: "L-0412", unidentified: false,
  expiresAt: now - 13 * day, receivedAt: now - 17 * day, daysAfterArrival: 4, onHand: 6, likelyTypedWrong: true,
  held: 0, inBins: 0, writable: 6, heldOrderId: undefined, unchecked: false,
  ...over,
});
const typo = lot({});
const sunscreen = lot({
  lotId: "lot_b" as Id<"stockLots">, variantId: "var_b" as Id<"productVariants">, revision: 7, productName: "Sunscreen SPF50", label: "50 ml",
  code: "L-0377", expiresAt: now - 5 * day, receivedAt: now - 180 * day, daysAfterArrival: 175, onHand: 2, writable: 2, likelyTypedWrong: false,
});
const review = (lots: ExpiredLot[], canWriteOff = true): ExpiredLotsReview => ({ canWriteOff, more: false, lots });
const sheet = (lots: ExpiredLot[]) => ({ more: false, lots });

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, node)));
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim().startsWith(name));
const labelled = (label: string) => document.querySelector(`[aria-label="${label}"]`) ?? undefined;
const click = (element: Element | undefined) => act(async () => (element as HTMLElement).click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.review = undefined;
  mock.sheet = undefined;
  mock.writeOff = vi.fn();
  mock.preview = undefined;
  mock.correct = vi.fn();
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
    expect(labelled("Expired lots")?.tagName).toBe("TABLE");
    expect(text()).not.toContain("฿");
    await click(button("Review 2 lots"));
    expect(onReview).toHaveBeenCalledOnce();
  });

  it("gives a receiver the list, folded on a phone, and nothing to write off", async () => {
    await render(createElement(ExpiredLotsCard, { review: review([typo], false), onReview: vi.fn() }));
    expect(text()).toContain("A stock lead will write them off or fix the date.");
    expect(button("Review")).toBeUndefined();
    const phoneList = () => document.querySelector<HTMLElement>('ul[aria-label="Expired lots"]')!;
    expect(phoneList().hidden).toBe(true);
    await click(button("Show 1 lot"));
    expect(phoneList().hidden).toBe(false);
    expect(phoneList().textContent).toContain("After-sun aloe gel · 200 ml");
    expect(phoneList().textContent).toContain("L-0412");
    await click(button("Show less"));
    expect(phoneList().hidden).toBe(true);
  });

  it("is one line on a phone for a lead: the count and Review, the lots being in the review", async () => {
    await render(createElement(ExpiredLotsCard, { review: review([typo, sunscreen]), onReview: vi.fn() }));
    expect(document.querySelector('ul[aria-label="Expired lots"]')).toBeNull();
    for (const part of ["table", "p.text-muted-foreground"]) expect(document.querySelector(part)!.className).toContain("max-sm:hidden");
    expect([...document.querySelectorAll("button")].map((item) => item.textContent)).toEqual(["Review 2 lots"]);
  });

  it("shows five rows of a long list, and the rest on request", async () => {
    const lots = Array.from({ length: 9 }, (_, index) => lot({ lotId: `lot_${index}` as Id<"stockLots">, code: `L-${index}` }));
    await render(createElement(ExpiredLotsCard, { review: review(lots), onReview: vi.fn() }));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(5);
    await click(button("+4 more"));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(9);
    await click(button("Show less"));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(5);
    await render(createElement(ExpiredLotsCard, { review: review(lots.slice(0, 5)), onReview: vi.fn() }));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(button("+")).toBeUndefined();
  });

  it("keeps a zero tile when nothing has expired", async () => {
    await render(createElement(ExpiredLotsCard, { review: review([]), onReview: vi.fn() }));
    expect(document.querySelector('[data-testid="expired-lots-tile"]')?.textContent).toContain("Nothing waiting for a check");
  });

  it("keeps a failed read inside the card with a retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mock.review = new Error("Server Error");
    await render(createElement(LotsBoundary, { resetKey: branchId }, createElement(ExpiredLotsSection, { branchId, onReview: vi.fn() })));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not load the lot details.");
    mock.review = review([typo]);
    await click(button("Try again"));
    expect(text()).toContain("Expired · 1 lot waiting for a check");
  });
});

describe("expired lots review sheet", () => {
  const open = () => render(createElement(ExpiredLotsReviewSheet, { branchId, branchName: "Main resort", onClose: vi.fn() }));

  it("ticks every writable lot, follows ticks and the shelf count, then writes off with the reviewed revisions and free units", async () => {
    mock.sheet = sheet([typo, sunscreen]);
    mock.writeOff.mockResolvedValue({ operationId: "op_1", units: 8, skipped: [] });
    await open();
    expect(text()).toContain(`Arrived ${staffDate(typo.receivedAt!)}. Expiry was 4 days later.`);
    expect(labelled("Fix date · L-0412")).toBeDefined();
    expect(button("Write off 2 lots · 8 units")).toBeDefined();
    await click(labelled("Write off Sunscreen SPF50 · 50 ml · L-0377"));
    expect(button("Write off 1 lot · 6 units")).toBeDefined();
    await click(labelled("Write off Sunscreen SPF50 · 50 ml · L-0377"));
    expect(labelled("Found on the shelf, L-0412: 6")).toBeDefined();
    await click(labelled("One fewer of L-0412"));
    expect(labelled("Found on the shelf, L-0412: 5")).toBeDefined();
    expect(text()).toContain("1 unit not found. It goes out as Lost, not Expired.");
    await click(button("Write off 2 lots · 8 units"));
    expect(text()).toContain("Write off 8 units from 2 lots?");
    expect(text()).toContain("L-0412 looks typed wrong. Check the box before you write it off.");
    expect(text()).toContain("Made a mistake? A lead can undo a write-off from Activity.");
    // Nothing is posted before the button that says exactly what it posts.
    expect(mock.writeOff).not.toHaveBeenCalled();
    await click(button("Write off 8 units from 2 lots"));
    expect(mock.writeOff).toHaveBeenCalledWith(expect.objectContaining({
      branchId, lots: [
        { lotId: typo.lotId, expectedRevision: 3, free: 6, found: 5 },
        { lotId: sunscreen.lotId, expectedRevision: 7, free: 2, found: 2 },
      ],
    }));
    mock.sheet = sheet([]);
    await open();
    expect(text()).toContain("2 lots written off · 8 units");
    expect(text()).toContain("Nothing else has expired at Main resort.");
    expect(button("Undo")).toBeUndefined();
  });

  it("says when the expiry was before the lot arrived", async () => {
    mock.sheet = sheet([lot({ receivedAt: now - 10 * day, expiresAt: now - 13 * day, daysAfterArrival: -3 })]);
    await open();
    expect(text()).toContain(`Arrived ${staffDate(now - 10 * day)}. Expiry was 3 days before.`);
  });

  it("counts only the free units, explains held and binned ones, offers the order, and reports what stayed", async () => {
    mock.sheet = sheet([lot({ ...sunscreen, onHand: 4, held: 1, inBins: 1, writable: 2, heldOrderId: "order_1" as Id<"orders"> })]);
    mock.writeOff.mockResolvedValue({ operationId: "op_1", units: 2, skipped: [{ lotId: sunscreen.lotId, held: 1, inBins: 1 }] });
    await open();
    expect(text()).toContain("1 unit is held for an order made before the lot expired.");
    expect(text()).toContain("1 unit is in a bin. Move it to Unassigned first.");
    const link = [...document.querySelectorAll("a")].find((item) => item.textContent === "Open the order");
    expect(link?.getAttribute("href")).toBe("/admin/checkout?order=order_1");
    expect(labelled("Found on the shelf, L-0377: 2")).toBeDefined();
    expect((labelled("One more of L-0377") as HTMLButtonElement).disabled).toBe(true);
    expect(text()).toContain("Count only the 2 free units. Held and binned units stay in stock and are counted separately.");
    await click(button("Write off 1 lot · 2 units"));
    expect(text()).toContain("Stays in stock: Held 1 · In bins 1");
    await click(button("Write off 2 units from 1 lot"));
    expect(mock.writeOff).toHaveBeenCalledWith(expect.objectContaining({ lots: [{ lotId: sunscreen.lotId, expectedRevision: 7, free: 2, found: 2 }] }));
    expect(text()).toContain("1 lot written off · 2 units");
    expect(text()).toContain("2 held or binned units stayed in stock.");
    expect([...document.querySelectorAll('[role="status"] li')].map((item) => item.textContent)).toEqual(["Sunscreen SPF50 · 50 ml · L-0377 · Held 1 · In bins 1"]);
  });

  it("asks to tick a lot when none is ticked, and says when nothing can be written off", async () => {
    mock.sheet = sheet([sunscreen]);
    await open();
    await click(labelled("Write off Sunscreen SPF50 · 50 ml · L-0377"));
    expect(button("Tick the lots to write off")?.disabled).toBe(true);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    mock.sheet = sheet([lot({ ...sunscreen, held: 2, writable: 0 }), lot({ ...typo, unchecked: true, writable: 0 })]);
    await open();
    expect(button("Nothing here can be written off now.")?.disabled).toBe(true);
    expect(text()).toContain("Can't check this item now. Nothing from this lot can be written off until its stock is checked.");
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  it("names the lot that changed and writes nothing, also when fewer units are free now", async () => {
    const legacy = lot({ ...sunscreen, code: "Pre-tracking stock (verify lot)", unidentified: true, likelyTypedWrong: false, receivedAt: undefined, daysAfterArrival: undefined });
    // A date fixed meanwhile at another branch means the lot is no longer expired: the same reload.
    for (const code of ["STALE_STOCK_LOT", "STOCK_FOUND_NOT_FREE", "STOCK_LOT_NOT_EXPIRED"]) {
      mock.sheet = sheet([typo, legacy]);
      mock.writeOff.mockRejectedValue(new ConvexError({ code, message: "Stock changed.", lotId: legacy.lotId }));
      await open();
      expect(labelled("Write off Sunscreen SPF50 · 50 ml · Lot not identified")).toBeDefined();
      expect(labelled("Fix date · Lot not identified")).toBeUndefined();
      await click(button("Write off 2 lots"));
      await click(button("Write off 8 units"));
      expect(text()).toContain("Sunscreen SPF50 · 50 ml · Lot not identified changed while you were looking.");
      expect(text()).not.toContain("Pre-tracking stock");
      expect(text()).toContain("Nothing was written off.");
      expect(button("Reload and check again")).toBeDefined();
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
    }
  });

  it("shows any other refusal and stays on the confirm", async () => {
    mock.sheet = sheet([sunscreen]);
    mock.writeOff.mockRejectedValue(new ConvexError({ code: "STOCK_NOTHING_TO_WRITE_OFF", message: "These units are held for orders or in bins. Release or move them first." }));
    await open();
    await click(button("Write off 1 lot"));
    await click(button("Write off 2 units"));
    expect(document.querySelector('p[role="alert"]')?.textContent).toBe("These units are held for orders or in bins. Release or move them first.");
    expect(text()).toContain("Write off 2 units from 1 lot?");
    expect(text()).not.toContain("changed while you were looking");
  });

  it("keeps a failed read inside the sheet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mock.sheet = new Error("Server Error");
    await open();
    expect(document.querySelector('[data-testid="expired-lots-review"] [role="alert"]')?.textContent).toContain("Could not load the lot details.");
  });

  it("tells someone who can't write lots off who can, when a link opened it", async () => {
    mock.review = review([typo], false);
    mock.sheet = new Error("STOCK_FORBIDDEN");
    await open();
    expect(text()).toContain("A stock lead will write them off or fix the date.");
    expect(text()).not.toContain("Could not load");
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  it("says when nothing has expired", async () => {
    mock.sheet = sheet([]);
    await open();
    expect(text()).toContain("Nothing has expired");
    // A lot is good through its printed day, so it arrives here at the following midnight.
    expect(text()).toContain("Lots show here from the day after their expiry date.");
  });

  describe("fix date", () => {
    const preview = (over: Partial<ExpiredLot>) => ({
      canCorrect: true,
      details: { code: over.code ?? typo.code, expiresAt: over.expiresAt ?? typo.expiresAt, receivedAt: typo.receivedAt },
      here: { onHand: 6, free: 6 }, branches: [{ branchId, name: "Main resort", onHand: 6, here: true }], holds: [],
    });
    const fixTo = async (ms: number) => {
      await click(labelled("Fix date · L-0412"));
      expect((document.querySelector('input[type="radio"][value="typed_wrong"]') as HTMLInputElement).checked).toBe(true);
      await act(async () => {
        const input = document.getElementById("fix-expiry-date") as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, resortTodayIso(ms));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click([...document.querySelectorAll('[data-testid="fix-expiry"] button')].find((item) => item.textContent === "Save new date"));
    };

    it("drops a lot that sells again from the list and keeps the rest ticked", async () => {
      mock.sheet = sheet([typo, sunscreen]);
      mock.preview = preview({});
      mock.correct.mockResolvedValue({ correctionId: "c_1", changed: 1, sellsAgain: true });
      await open();
      await fixTo(now + 300 * day);
      expect(mock.correct).toHaveBeenCalledWith(expect.objectContaining({ lotId: typo.lotId, reasonCode: "typed_wrong", changes: { expiresAt: resortMidnight(resortTodayIso(now + 300 * day)) } }));
      expect(document.querySelector('[data-testid="fix-expiry"]')).toBeNull();
      expect(text()).toContain("Date fixed · L-0412 sells again");
      expect(labelled("Write off After-sun aloe gel · 200 ml · L-0412")).toBeUndefined();
      expect(button("Write off 1 lot · 2 units")).toBeDefined();
    });

    it("brings a lot back with its new date when that date has passed too", async () => {
      mock.sheet = sheet([typo, sunscreen]);
      mock.preview = preview({});
      mock.correct.mockImplementation(async () => {
        mock.sheet = sheet([lot({ expiresAt: now - 2 * day, daysAfterArrival: 15, likelyTypedWrong: false }), sunscreen]);
        return { correctionId: "c_1", changed: 1, sellsAgain: false };
      });
      await open();
      await fixTo(now - 2 * day);
      expect(text()).toContain("Date fixed · L-0412 is still expired");
      expect(text()).toContain(`expired ${staffDate(now - 2 * day)}`);
      expect(text()).not.toContain(`expired ${staffDate(now - 13 * day)}`);
    });
  });
});
