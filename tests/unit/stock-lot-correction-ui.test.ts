// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CorrectLotSheet, FixExpirySheet, type LotCorrectionPreview } from "@/components/stock/StockLotCorrection";
import { LotHistory } from "@/components/stock/StockLotHistory";
import { staffDate, staffDateTime } from "@/shared/format/dates";

const branchId = "branch_1" as Id<"branches">;
const beachId = "branch_2" as Id<"branches">;
const lotId = "lot_a" as Id<"stockLots">;
const variantId = "var_a" as Id<"productVariants">;
const day = 24 * 60 * 60 * 1000;
const mock = vi.hoisted(() => ({
  preview: undefined as unknown,
  history: undefined as unknown,
  correct: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    const value = name === getFunctionName(api.commerce.stockLots.previewLotCorrection) ? mock.preview
      : name === getFunctionName(api.commerce.stockLots.lotHistory) ? mock.history : undefined;
    if (value instanceof Error) throw value;
    return value;
  },
  useMutation: (ref: FunctionReference<"mutation">) =>
    getFunctionName(ref) === getFunctionName(api.commerce.stockLots.correctLot) ? mock.correct : vi.fn(),
}));

/** A plain field in place of the calendar popover: the sheets only need the ISO value in and out. */
vi.mock("@/components/ui/date-picker", async () => {
  const { createElement: element } = await import("react");
  return {
    DatePicker: ({ value, onValueChange, ...props }: { id?: string; value?: string; onValueChange?: (value: string) => void; "aria-invalid"?: boolean; "aria-describedby"?: string }) =>
      element("input", { ...props, value: value ?? "", onChange: (event: { target: { value: string } }) => onValueChange?.(event.target.value) }),
  };
});

const now = Date.now();
const iso = (ms: number) => resortTodayIso(ms);
const lot = { lotId, code: "L-0412", productName: "After-sun aloe gel", label: "200 ml" };
const preview = (over: Partial<LotCorrectionPreview> = {}): LotCorrectionPreview => ({
  lotId, variantId, productName: "After-sun aloe gel", label: "200 ml", unidentified: false,
  details: { code: "L-0412", expiresAt: resortMidnight(iso(now - 13 * day)), receivedAt: now - 17 * day },
  canCorrect: true, blocked: undefined, blockedBranch: undefined, lastChange: undefined, here: { onHand: 6, free: 6 },
  branches: [{ branchId, name: "Main resort", onHand: 6, here: true, canEdit: true }],
  holds: [],
  ...over,
});
const beach = { branchId: beachId, name: "Beach shop", onHand: 3, here: false, canEdit: true };

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, node)));
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === name) as HTMLButtonElement | undefined;
const click = (element: Element | undefined) => act(async () => (element as HTMLElement).click());
const radio = (label: string) => [...document.querySelectorAll("label")].find((item) => item.textContent === label)?.querySelector("input") as HTMLInputElement;
const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((item) => item.textContent);
const type = (id: string, value: string) => act(async () => {
  const input = document.getElementById(id) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.preview = undefined;
  mock.history = undefined;
  mock.correct = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("fix expiry sheet", () => {
  const onSaved = vi.fn();
  const open = (likelyTypedWrong = true) => render(createElement(FixExpirySheet, { branchId, lot, likelyTypedWrong, onClose: vi.fn(), onSaved }));

  it("starts on Typed wrong, waits for a new date, checks it against the arrival day, and says when the lot sells again", async () => {
    mock.preview = preview();
    mock.correct.mockResolvedValue({ correctionId: "c_1", changed: 1, sellsAgain: true });
    await open();
    expect(text()).toContain("After-sun aloe gel · 200 ml · L-0412");
    expect(text()).toContain(`Expiry now${staffDate(now - 13 * day)}`);
    expect(radio("Typed wrong").checked).toBe(true);
    expect(text()).toContain("Pick the date printed on the box.");
    expect(button("Save new date")?.disabled).toBe(true);

    await type("fix-expiry-date", iso(now - 20 * day));
    expect(alerts()).toContain(`The expiry can't be before the day this lot arrived (${staffDate(now - 17 * day)}).`);
    expect(button("Save new date")?.disabled).toBe(true);

    await type("fix-expiry-date", iso(now - 3 * day));
    expect(text()).toContain("This date has passed too, so the lot stays out of sales.");

    await type("fix-expiry-date", iso(now + 300 * day));
    expect(text()).toContain("6 units can be sold again right away.");
    expect(text()).not.toContain("฿");
    await click(button("Save new date"));
    expect(mock.correct).toHaveBeenCalledWith(expect.objectContaining({
      branchId, lotId, expected: preview().details, changes: { expiresAt: resortMidnight(iso(now + 300 * day)) }, reasonCode: "typed_wrong",
    }));
    expect(onSaved).toHaveBeenCalledWith({ sellsAgain: true });
  });

  it("names the other branch, saves for both, and asks for a reason when none is picked", async () => {
    mock.preview = preview({ branches: [preview().branches[0], beach] });
    mock.correct.mockResolvedValue({ correctionId: "c_1", changed: 1, sellsAgain: true });
    await open(false);
    expect(text()).toContain("L-0412 also has 3 units at Beach shop.");
    expect(text()).toContain("The change applies there too");
    await type("fix-expiry-date", iso(now + 300 * day));
    await click(button("Save for both branches"));
    expect(alerts()).toContain("Enter a reason for this correction.");
    expect(mock.correct).not.toHaveBeenCalled();
    await click(radio("Other"));
    await click(button("Save for both branches"));
    expect(mock.correct).not.toHaveBeenCalled();
    await type("lot-correction-text", "Label was smudged");
    await click(button("Save for both branches"));
    expect(mock.correct).toHaveBeenCalledWith(expect.objectContaining({ reasonCode: "other", reason: "Label was smudged" }));
  });

  it("stops an earlier date that would end a hold, but not a later one", async () => {
    const expiresAt = resortMidnight(iso(now + 30 * day));
    mock.preview = preview({ details: { code: "L-0412", expiresAt, receivedAt: now - 17 * day }, holds: [{ expiresAt: now + 10 * day, quantity: 2 }] });
    await open(false);
    await type("fix-expiry-date", iso(now + 5 * day));
    expect(alerts()).toContain("2 units of this lot are held for an order. This date would stop them being sold. Release the hold first, or pick a later date.");
    expect(button("Save new date")?.disabled).toBe(true);
    await type("fix-expiry-date", iso(now + 60 * day));
    expect(alerts()).toHaveLength(0);
    expect(button("Save new date")?.disabled).toBe(false);
  });

  it("tells a receiver and a lead from one branch why they can't change the date", async () => {
    mock.preview = preview({ canCorrect: false, blocked: "role" });
    await open();
    expect(text()).toContain("You can't change this date");
    expect(text()).toContain("Only stock leads can fix lot dates.");
    expect(document.getElementById("fix-expiry-date")).toBeNull();
    expect(button("Close")).toBeDefined();
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    mock.preview = preview({ canCorrect: false, blocked: "otherBranch", blockedBranch: "Beach shop" });
    await open();
    expect(text()).toContain("L-0412 also has stock at Beach shop, where you're not a stock lead. Ask a lead there or an owner.");
  });

  it("names who changed the lot meanwhile, saves nothing, and starts again from the latest on Reload", async () => {
    mock.preview = preview();
    const changedAt = now - 60_000;
    const current = { code: "L-0412", expiresAt: resortMidnight(iso(now + 200 * day)), receivedAt: now - 17 * day };
    mock.correct.mockRejectedValue(new ConvexError({ code: "STALE_STOCK_LOT_DETAILS", message: "Changed.", changedBy: "nok@example.com", changedAt, current }));
    await open();
    await type("fix-expiry-date", iso(now + 300 * day));
    await click(button("Save new date"));
    expect(text()).toContain(`nok@example.com changed this lot at ${staffDateTime(changedAt)}.`);
    expect(text()).toContain(`Expiry: ${staffDate(now - 13 * day)} → ${staffDate(now + 200 * day)}`);
    expect(text()).toContain("Your change wasn't saved.");
    expect(button("Save new date")?.disabled).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    mock.preview = preview({ details: { code: "L-0412", expiresAt: resortMidnight(iso(now + 200 * day)), receivedAt: now - 17 * day } });
    await open();
    expect(text()).toContain(`Expiry now${staffDate(now - 13 * day)}`);
    await click(button("Reload"));
    expect(text()).not.toContain("changed this lot");
    expect(text()).toContain(`Expiry now${staffDate(now + 200 * day)}`);
  });

  it("opens a lot whose expiry is before its arrival on the hint, and checks the arrival once a date is picked", async () => {
    mock.preview = preview({ details: { code: "L-0412", expiresAt: resortMidnight(iso(now - 20 * day)), receivedAt: now - 17 * day } });
    await open();
    expect(alerts()).toEqual([]);
    expect(text()).toContain("Pick the date printed on the box.");
    expect(document.getElementById("fix-expiry-date")?.getAttribute("aria-invalid")).not.toBe("true");
    await type("fix-expiry-date", iso(now - 19 * day));
    expect(alerts()).toEqual([`The expiry can't be before the day this lot arrived (${staffDate(now - 17 * day)}).`]);
  });

  it("ties each error to its field", async () => {
    mock.preview = preview();
    await open(false);
    await type("fix-expiry-date", iso(now - 20 * day));
    const field = document.getElementById("fix-expiry-date")!;
    expect(document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent).toContain("can't be before the day this lot arrived");
    await type("fix-expiry-date", iso(now + 300 * day));
    await click(radio("Other"));
    await click(button("Save new date"));
    const reason = document.getElementById("lot-correction-text")!;
    expect(document.getElementById(reason.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Enter a reason for this correction.");
    expect(document.getElementById(radio("Other").closest("fieldset")?.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Enter a reason for this correction.");
  });

  it("counts every branch holding the lot, also when this branch has none", async () => {
    mock.preview = preview({ here: { onHand: 0, free: 0 }, branches: [beach] });
    await open();
    await type("fix-expiry-date", iso(now + 300 * day));
    expect(text()).toContain("L-0412 also has 3 units at Beach shop.");
    expect(button("Save new date")).toBeDefined();
    expect(text()).not.toContain("Save for both branches");
  });

  it("shows a refusal from the server in words", async () => {
    mock.preview = preview();
    mock.correct.mockRejectedValue(new ConvexError({ code: "STOCK_LOT_HELD", message: "Held.", units: 3 }));
    await open();
    await type("fix-expiry-date", iso(now + 300 * day));
    await click(button("Save new date"));
    expect(alerts()).toContain("3 units of this lot are held for an order. This date would stop them being sold. Release the hold first, or pick a later date.");
  });
});

describe("correct lot sheet", () => {
  const onSaved = vi.fn();
  const open = () => render(createElement(CorrectLotSheet, { branchId, branchName: "Main resort", lot, onClose: vi.fn(), onSaved }));
  const future = { code: "L-0412", expiresAt: resortMidnight(iso(now + 200 * day)), receivedAt: now - 17 * day };

  it("builds the before → after as staff type and saves at once when only this branch holds the lot", async () => {
    mock.preview = preview({ details: future });
    mock.correct.mockResolvedValue({ correctionId: "c_1", changed: 2, sellsAgain: false });
    await open();
    expect(text()).toContain("6 on hand at Main resort · change the quantity with a count or an adjustment.");
    expect(text()).toContain("No changes yet");
    await type("correct-lot-code", "");
    await click(radio("Typed wrong"));
    await click(button("Save correction"));
    expect(alerts()).toContain("Enter the lot code printed on the stock.");
    expect(document.getElementById(document.getElementById("correct-lot-code")!.getAttribute("aria-describedby") ?? "")?.textContent)
      .toBe("Enter the lot code printed on the stock.");
    await type("correct-lot-code", " L-0421 ");
    await type("correct-lot-supplier", "S-9");
    expect(text()).toContain("Lot code: L-0412 → L-0421");
    expect(text()).toContain("Supplier lot: — → S-9");
    expect(text()).not.toContain("฿");
    await click(button("Save correction"));
    expect(text()).not.toContain("Save this correction?");
    expect(mock.correct).toHaveBeenCalledWith(expect.objectContaining({
      expected: future, changes: { code: "L-0421", supplierCode: "S-9" }, reasonCode: "typed_wrong",
    }));
    expect(onSaved).toHaveBeenCalledWith(2);
  });

  it("asks for nothing to save when nothing changed, and refuses a future arrival", async () => {
    mock.preview = preview({ details: future });
    await open();
    await click(radio("Supplier changed"));
    await click(button("Save correction"));
    expect(alerts()).toContain("Change at least one detail.");
    await type("correct-lot-arrived", iso(now + 2 * day));
    expect(alerts()).toContain("The arrival date can't be after today.");
    expect(mock.correct).not.toHaveBeenCalled();
  });

  it("confirms first when the change also applies at another branch, and returns to the form on a refusal", async () => {
    mock.preview = preview({ details: future, branches: [preview().branches[0], beach] });
    mock.correct.mockRejectedValue(new ConvexError({ code: "LOT_CODE_TAKEN", message: "Taken.", lotCode: "L-0500" }));
    await open();
    await type("correct-lot-code", "L-0500");
    await click(radio("Typed wrong"));
    await click(button("Save correction"));
    expect(text()).toContain("Save this correction?");
    expect(text()).toContain("L-0412 also has 3 units at Beach shop.");
    expect(mock.correct).not.toHaveBeenCalled();
    await click(button("Save correction"));
    expect(mock.correct).toHaveBeenCalledOnce();
    expect(alerts()).toContain("Another lot of this item already uses L-0500.");
    expect(text()).not.toContain("Save this correction?");
  });

  it("shows the details without fields to someone who can't correct them", async () => {
    mock.preview = preview({ details: { code: "L-0412", expiresAt: future.expiresAt }, canCorrect: false, blocked: "role" });
    await open();
    expect(text()).toContain("Supplier lot—");
    expect(text()).toContain("ArrivedNot recorded");
    expect(text()).toContain("Only stock leads can correct lots. If a detail looks wrong, tell a stock lead.");
    expect(document.querySelectorAll("input")).toHaveLength(0);
    expect(button("Save correction")).toBeUndefined();
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Lot details · L-0412");
  });

  it("titles the sheet for correcting when the lot can be corrected", async () => {
    mock.preview = preview({ details: future });
    await open();
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Correct lot L-0412");
  });
});

describe("lot history", () => {
  const open = () => render(createElement(LotHistory, { branchId, lotId, code: "L-0412", variantId, onClose: vi.fn() }));

  it("lists corrections, the expiry and movements newest first, and points to Activity for older lines", async () => {
    const before = { code: "L-0412", expiresAt: now - 13 * day, receivedAt: now - 17 * day };
    mock.history = {
      more: true,
      entries: [
        { type: "correction", at: now - day, actorLabel: "nok@example.com", branchName: "Beach shop", reasonCode: "typed_wrong", before, after: { ...before, expiresAt: now + 300 * day } },
        { type: "correction", at: now - 2 * day, actorLabel: "ploy@example.com", reasonCode: "other", reason: "Box relabelled", before: { ...before, code: "L-412" }, after: before },
        { type: "expired", at: now - 13 * day },
        { type: "movement", at: now - 14 * day, movementId: "m_2", movementKind: "write_off", reasonCode: "damaged", actorLabel: "ben@example.com", quantity: -1 },
        { type: "movement", at: now - 15 * day, movementId: "m_1", movementKind: "sale", quantity: -2 },
      ],
    };
    await open();
    const lines = [...document.querySelectorAll('[data-testid="lot-history"] li')].map((item) => item.textContent);
    expect(lines).toEqual([
      `${staffDateTime(now - day)}Corrected by nok@example.com at Beach shop · Typed wrongExpiry: ${staffDate(now - 13 * day)} → ${staffDate(now + 300 * day)}`,
      `${staffDateTime(now - 2 * day)}Corrected by ploy@example.com · OtherLot code: L-412 → L-0412“Box relabelled”`,
      `${staffDateTime(now - 13 * day)}Expired · stopped selling`,
      `${staffDateTime(now - 14 * day)}Written off by ben@example.com · −1 · Damaged`,
      `${staffDateTime(now - 15 * day)}Sold · −2`,
    ]);
    expect(text()).toContain("Older lines are in Activity.");
    const link = [...document.querySelectorAll("a")].find((item) => item.textContent === "See Activity");
    expect(link?.getAttribute("href")).toBe(`/admin/stock/activity?variantId=${variantId}`);
  });

  it("says when nothing has happened yet", async () => {
    mock.history = { more: false, entries: [] };
    await open();
    expect(text()).toContain("Nothing has happened to this lot here yet.");
    expect(text()).not.toContain("See Activity");
  });
});
