// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { ConvexError } from "convex/values";
import type { Doc } from "convex/_generated/dataModel";
import { createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { commerceRefusal } from "@/components/checkout/commerce-refusals";
import type { AdjustKind, AdjustInput, AdjustTarget, AttemptStatus, CheckoutTerms, ExternalMethod, LegState, PayoutState, ReturnPart, ReturnStatus, SaleKind, SaleSwitch } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { cannedCheckout, checkoutDesignStates } from "../support/canned-checkout";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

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

  it("reads stock mode's own server codes as refusals", () => {
    expect(commerceRefusal(new ConvexError({ code: "stock_short", message: "Only 1 can be sold.", sellable: 1 }))).toEqual({ code: "STOCK_SHORT", sellable: 1 });
    expect(commerceRefusal(new ConvexError({ code: "stock_mode_locked", message: "Count first." }))).toEqual({ code: "STOCK_MODE_LOCKED" });
    expect(commerceRefusal(new ConvexError({ code: "reason_required", message: "Choose a reason first." }))).toEqual({ code: "REASON_REQUIRED" });
    expect(commerceRefusal(new ConvexError({ code: "reason_too_long", message: "Too long." }))).toEqual({ code: "REASON_TOO_LONG", max: 200 });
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
const mount = (backend: ReturnType<typeof cannedCheckout>, child: ReactElement) =>
  act(async () => root.render(createElement(FixtureProvider, { backend }, child)));

describe("today's checkout on the canned states", () => {
  function Page({ orderId }: { orderId: string | null }) {
    return createElement(CheckoutView, { orderId: orderId as never, onOrderChange: () => {}, onPaid: () => {} });
  }
  /** React's useId counters differ between two roots; nothing else may. */
  const markup = () => document.body.innerHTML.replace(/_r_\w+_/g, "_r_");
  it.each(checkoutDesignStates.map(({ key, orderId }) => [key, orderId] as const))("renders %s the same with or without commerce attached", async (state, orderId) => {
    await mount(cannedCheckout(state), createElement(Page, { orderId }));
    const today = markup();
    expect(today).toContain("checkout-catalog");
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await mount(cannedCheckout(state, "live"), createElement(Page, { orderId }));
    expect(markup()).toBe(today);
  });
});
