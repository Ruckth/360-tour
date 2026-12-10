// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { ConvexError } from "convex/values";
import type { Doc } from "convex/_generated/dataModel";
import { createElement, useEffect, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { commerceRefusal } from "@/components/checkout/commerce-refusals";
import type { AdjustKind, AdjustInput, AdjustTarget, AttemptStatus, CheckoutTerms, ExternalMethod, HistoryEntry, LegState, PayoutState, ReturnPart, ReturnStatus, SaleKind, SaleSwitch } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { checkoutDesignStates, commerceDesignStates, createFixtureBackend } from "@/components/checkout/fixture-backend";
import { useHistory } from "@/components/checkout/commerce";
import { useCommerceAccess } from "@/components/checkout/pay-desk-backend";

describe("commerce view types follow storage", () => {
  it("derives every stored enum from the schema", () => {
    expectTypeOf<SaleKind>().toEqualTypeOf<"products" | "vouchers" | "sessionPackages" | "mixedPackages" | "credit" | "memberships">();
    expectTypeOf<SaleSwitch>().toEqualTypeOf<"off" | "managers" | "everyone">();
    expectTypeOf<CheckoutTerms["packageSplit"]>().toEqualTypeOf<Doc<"commerceSettings">["packageSplit"]>();
    expectTypeOf<ExternalMethod>().toEqualTypeOf<"cash" | "promptpay" | "card" | "transfer">();
    expectTypeOf<LegState>().toEqualTypeOf<"planned" | "instructed" | "taken" | "declined" | "unknown">();
    expectTypeOf<AttemptStatus>().toEqualTypeOf<Doc<"paymentAttempts">["status"]>();
    expectTypeOf<ReturnStatus>().toEqualTypeOf<"authorized" | "completed" | "cancelled">();
    expectTypeOf<PayoutState>().toEqualTypeOf<"owed" | "instructed" | "given" | "failed" | "unknown" | "cancelled">();
    expectTypeOf<ReturnPart>().toEqualTypeOf<Doc<"orderReturns">["parts"][number]>();
    expectTypeOf<AdjustTarget["targetType"]>().toEqualTypeOf<Doc<"commerceAdjustments">["targetType"]>();
    expectTypeOf<AdjustTarget["targetId"]>().toEqualTypeOf<Doc<"commerceAdjustments">["targetId"]>();
    // Take back, payment corrections and session waivers use dedicated flows.
    expectTypeOf<Exclude<AdjustKind, AdjustInput["kind"]>>().toEqualTypeOf<"takeBack" | "amendPayment" | "waive">();
    expectTypeOf<Exclude<AdjustInput["kind"], AdjustKind>>().toEqualTypeOf<never>();
  });

  it("reads a typed refusal and nothing else", () => {
    const refusal = commerceRefusal(new ConvexError({ code: "VOUCHER_PAUSED", maskedCode: "GV-••••-Q9XD" }));
    expect(refusal).toEqual({ code: "VOUCHER_PAUSED", maskedCode: "GV-••••-Q9XD" });
    expect(commerceRefusal(new ConvexError({ code: "NEEDS_APPROVAL", kind: "refund" }))).toBeNull();
    expect(commerceRefusal(new ConvexError("Plain message"))).toBeNull();
    expect(commerceRefusal(new Error("Network"))).toBeNull();
    expect(commerceRefusal(null)).toBeNull();
  });
});

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
const mount = (backend: ReturnType<typeof createFixtureBackend>, child: ReactElement) =>
  act(async () => root.render(createElement(FixtureProvider, { backend }, child)));

/** The commerce readers the canned preview answers, called the way a screen would. */
const seen: { current: Views } = { current: {} as Views };
const GRANT = { targetType: "grant", targetId: "fxgrantmaya" as never } as const;
function ReadEverything() {
  const views = {
    access: useCommerceAccess()!,
    staffHistory: useHistory(GRANT, "staff").results,
    guestHistory: useHistory(GRANT, "guest").results,
  };
  useEffect(() => { seen.current = views; });
  return null;
}
type Views = { access: NonNullable<ReturnType<typeof useCommerceAccess>>; staffHistory: HistoryEntry[]; guestHistory: HistoryEntry[] };
const read = async (backend: ReturnType<typeof createFixtureBackend>) => {
  // Each read is a fresh page: nothing kept from the previous backend.
  await act(async () => root.render(null));
  seen.current = {} as Views;
  await mount(backend, createElement(ReadEverything));
  // History's mappers load with the first History read.
  for (let i = 0; i < 50 && !seen.current.staffHistory?.length; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  return seen.current;
};

describe("commerce fixtures", () => {
  it("reads as every switch Off and direct payments without a commerce state", async () => {
    const view = await read(createFixtureBackend("spa"));
    expect(view.access.switches).toEqual({ products: "off", vouchers: "off", sessionPackages: "off", mixedPackages: "off" });
    expect(Object.values(view.access.canSell)).toEqual([false, false, false, false]);
    expect(view.access.paymentsMode).toBe("direct");
    expect(view.staffHistory).toEqual([]);
  });

  it("ships dark: nothing sellable, payments direct", async () => {
    const view = await read(createFixtureBackend("empty", "dark"));
    expect(view.access.switches).toEqual({ products: "off", vouchers: "off", sessionPackages: "off", mixedPackages: "off" });
    expect(Object.values(view.access.canSell)).toEqual([false, false, false, false]);
    expect(view.access.paymentsMode).toBe("direct");
  });

  it("never shows staff names or reasons in the guest history", async () => {
    const view = await read(createFixtureBackend("empty", "live"));
    expect(view.staffHistory.length).toBeGreaterThan(0);
    expect(view.staffHistory.every((entry) => entry.staff)).toBe(true);
    expect(view.guestHistory).toHaveLength(view.staffHistory.length);
    expect(view.guestHistory.some((entry) => "staff" in entry)).toBe(false);
    expect(JSON.stringify(view.guestHistory)).not.toMatch(/Ploy|Nok|healthPause/);
  });

  it("applies each switch to the staff member's role", async () => {
    const rehearsal = await read(createFixtureBackend("empty", "rehearsal"));
    expect(rehearsal.access.switches).toMatchObject({ products: "managers", vouchers: "managers", sessionPackages: "off" });
    expect(rehearsal.access.canSell).toEqual({ products: true, vouchers: true, sessionPackages: false, mixedPackages: false });
    const live = await read(createFixtureBackend("empty", "live"));
    expect(Object.values(live.access.canSell)).toEqual([true, true, true, true]);
  });

  it("lists every state", () => {
    expect(commerceDesignStates).toEqual(["dark", "rehearsal", "live", "payment-in-progress", "sale-not-saved", "return-open", "expired-and-paused"]);
  });
});

describe("today's checkout on the old fixtures", () => {
  function Page({ orderId }: { orderId: string | null }) {
    return createElement(CheckoutView, { orderId: orderId as never, onOrderChange: () => {}, onPaid: () => {} });
  }
  /** React's useId counters differ between two roots; nothing else may. */
  const markup = () => document.body.innerHTML.replace(/_r_\w+_/g, "_r_");
  it.each(checkoutDesignStates.map(({ key, orderId }) => [key, orderId] as const))("renders %s the same with or without commerce attached", async (state, orderId) => {
    await mount(createFixtureBackend(state), createElement(Page, { orderId }));
    const today = markup();
    expect(today).toContain("checkout-catalog");
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await mount(createFixtureBackend(state, "live"), createElement(Page, { orderId }));
    expect(markup()).toBe(today);
  });
});
