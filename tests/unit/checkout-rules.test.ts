// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { CheckoutRulesPanel } from "@/components/admin/checkout-rules/CheckoutRulesPanel";
import { DEFAULT_TERMS } from "@/components/admin/checkout-rules/TermsForm";
import { staffAccessFor, type ShellRole } from "./admin-shell-convex";

type Switch = "off" | "managers" | "everyone";
const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  calls: [] as { name: string; args: unknown }[],
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  pages: {} as Record<string, unknown[]>,
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    state.calls.push({ name, args });
    return args === "skip" ? undefined : state.queries[name];
  },
  usePaginatedQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    state.calls.push({ name, args });
    return { results: args === "skip" ? [] : state.pages[name] ?? [], status: "Exhausted", loadMore: () => {} };
  },
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    return (state.mutations[name] ??= vi.fn().mockResolvedValue({ status: "applied", revision: 9, adjustmentId: "a" }));
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let role: ShellRole = "owner";

const TILL = { tillId: "till1", label: "Till 0000AAAA", since: 1_763_600_100_000 };
const switches = (patch: Partial<Record<string, Switch>> = {}) => ({ products: "off", vouchers: "off", sessionPackages: "off", mixedPackages: "off", ...patch });
function serve({ revision = 3, terms = DEFAULT_TERMS, sale = switches(), tills = [TILL], more = false, settingsId = null as string | null } = {}) {
  state.queries = {
    "pos/loyalty:program": { program: null, canEdit: role === "owner" },
    "pos/memberships:listPlans": { plans: [], canEdit: role === "owner" },
    "commerce/settings:getRules": { revision, terms, switches: sale, canEdit: role === "owner", settingsId },
    "commerce/tills:list": { tills, more },
  };
}
const render = async () => act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor(role) }, createElement(CheckoutRulesPanel, { onDirtyChange: () => {} }))));
const byText = (text: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === text);
const click = async (node: Element | null | undefined) => { expect(node).toBeTruthy(); await act(async () => (node as HTMLElement).click()); };
const type = async (node: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
});
const dialog = () => document.querySelector<HTMLElement>('[data-testid="rules-dialog"]');
const row = (kind: string) => document.querySelector<HTMLElement>(`[data-testid="switch-${kind}"]`)!;
const mutation = (name: string) => (state.mutations[name] ??= vi.fn().mockResolvedValue({ status: "applied", revision: 9, adjustmentId: "a" }));

beforeEach(() => {
  role = "owner";
  state.calls = [];
  state.mutations = {};
  state.pages = {};
  serve();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); localStorage.clear(); document.body.innerHTML = ""; });

describe("Settings › Checkout rules, owner", () => {
  it("only enables points after an owner supplies a valid earning rule", async () => {
    await render();
    await click(byText("Set up points"));
    const form = document.querySelector<HTMLFormElement>('[aria-labelledby="loyalty-program-title"] form')!;
    const [points, baht] = form.querySelectorAll<HTMLInputElement>('input:not([type=checkbox])');
    await click(byText("Save points settings", form));
    expect(mutation("pos/loyalty:setProgram")).not.toHaveBeenCalled();
    await type(points, "2");
    await type(baht, "100.50");
    await click(byText("Save points settings", form));
    expect(mutation("pos/loyalty:setProgram")).toHaveBeenCalledWith({
      expectedRevision: 0, status: "on", rule: { points: 2, perAmount: 10050 },
    });
  });

  it("asks for the current rule if another owner changes it during an edit", async () => {
    await render();
    await click(byText("Set up points"));
    state.queries["pos/loyalty:program"] = {
      canEdit: true, program: { revision: 1, status: "on", rule: { points: 3, perAmount: 2500 } },
    };
    await render();
    expect(byText("Save points settings")?.disabled).toBe(true);
    await click(byText("Load current settings"));
    expect(byText("Save points settings")?.disabled).toBe(false);
    expect(document.querySelector<HTMLInputElement>('[aria-labelledby="loyalty-program-title"] [inputmode="numeric"]')?.value).toBe("3");
  });
  it("shows every D20 rule at its default with the advisers note, and every kind Off until the owner switches it on", async () => {
    await render();
    expect(document.body.textContent).toContain("Defaults follow common Thai practice. Check them with your own advisers; you are responsible for the rules you set.");
    expect(document.querySelectorAll('[data-testid^="rule-"]')).toHaveLength(11);
    expect(document.querySelector<HTMLInputElement>("#rules-fullRefund")!.value).toBe("7");
    expect(document.querySelector('[data-testid="rule-split"]')!.textContent).toContain("Default: Voucher at face value.");
    expect(document.querySelector('[data-testid="rule-vat"]')!.textContent).toContain("Affects tax invoices and VAT reports.");
    // Said at the choice it is about, not about the whole rule.
    const vat = document.querySelector('[data-testid="rule-vat"]')!;
    expect(vat.querySelector("#rules-vat-note")!.textContent).toBe("At each use: Ask your accountant before you choose this.");
    expect(vat.querySelector("#rules-vat-hint")!.textContent).not.toContain("accountant");
    expect(document.querySelectorAll('[id$="-note"][id^="rules-"]')).toHaveLength(1);
    // Off · Managers only · Everyone, all Off, and each can be raised at once.
    const products = row("products");
    expect([...products.querySelectorAll("button")].map((node) => [node.textContent, node.disabled])).toEqual([["Off", false], ["Managers only", false], ["Everyone", false]]);
    const cards = [...document.querySelectorAll("[data-testid]")].map((node) => node.getAttribute("data-testid"));
    expect(cards.indexOf("sale-switches")).toBeLessThan(cards.indexOf("checkout-tills"));
    expect(cards.indexOf("checkout-tills")).toBeLessThan(cards.indexOf("terms-form"));
  });

  it("keeps each rule to one line, with the long text behind Why, and says nobody can sell once", async () => {
    await render();
    const rule = document.querySelector('[data-testid="rule-expiry"]')!;
    const why = rule.querySelector<HTMLButtonElement>('button[aria-controls="rules-expiry-hint"]')!;
    const hint = rule.querySelector<HTMLElement>("#rules-expiry-hint")!;
    expect(why.textContent).toBe("Why");
    expect(why.getAttribute("aria-label")).toBe("Why: Package expiry");
    expect([why.getAttribute("aria-expanded"), hint.hidden]).toEqual(["false", true]);
    expect(rule.textContent).toContain("Affects guests whose packages expire.");
    await click(why);
    expect([why.getAttribute("aria-expanded"), hint.hidden]).toEqual(["true", false]);
    expect(document.body.textContent!.split(/nobody can sell these yet/i)).toHaveLength(2);
    expect(document.querySelector('[data-testid="terms-form"]')!.textContent).not.toContain("keeps its terms");
  });

  it("adds a membership plan with fixed prices and grants write controls only to the owner", async () => {
    await render();
    const plans = document.querySelector('[data-testid="membership-plans"]')!;
    expect(plans.textContent).toContain("No plans yet.");
    await click(byText("Add plan", plans));
    const form = plans.querySelector("form")!;
    await type(form.querySelector<HTMLInputElement>('input[id$="-name"]')!, "  Silver  ");
    await type(form.querySelector<HTMLInputElement>('input[id$="-price"]')!, "1500");
    await click(form.querySelectorAll('input[type="checkbox"]')[1]);
    await act(async () => form.requestSubmit());
    expect(mutation("pos/memberships:createPlan")).toHaveBeenCalledWith({
      name: "Silver", price: 150000, durationMonths: 12, discountPercent: 1000, categories: ["services", "products"],
    });
    expect(plans.querySelector("form")).toBeNull();

    role = "manager";
    serve();
    await render();
    expect(byText("Add plan", plans)).toBeUndefined();
  });

  it("saves a rule change with before → after and a reason, and keeps the other refund period", async () => {
    await render();
    await type(document.querySelector<HTMLInputElement>("#rules-fullRefund")!, "14");
    await type(document.querySelector<HTMLInputElement>("#rules-dueCard")!, "30");
    expect(document.querySelector('[data-testid="rules-save-bar"]')!.textContent).toContain("2 changes not saved");
    await click(byText("Save"));
    expect(dialog()!.textContent).toContain("Save 2 changes?");
    expect(dialog()!.querySelector('[data-testid="rules-diff"]')!.textContent).toContain("Full refund if unused within · 7 days");
    expect(dialog()!.querySelector('[data-testid="rules-diff"]')!.textContent).toContain("30 days");
    // No reason, no save.
    await click(byText("Save", dialog()!));
    expect(mutation("commerce/settings:updateRules")).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("Choose or type a reason first.");
    await click(byText("Adviser's advice", dialog()!));
    await click(byText("Save", dialog()!));
    expect(mutation("commerce/settings:updateRules")).toHaveBeenCalledWith({
      expectedRevision: 3, clientKey: expect.any(String), reason: "Adviser's advice",
      terms: { unusedFullRefundDays: 14, refundDueDays: { cashOrTransfer: 15, card: 30 } },
    });
    expect(dialog()).toBeNull();
  });

  it("refuses to save a validity of zero or a fraction", async () => {
    await render();
    await type(document.querySelector<HTMLInputElement>("#rules-packageDays")!, "0");
    await click(byText("Save"));
    expect(dialog()).toBeNull();
    expect(document.querySelector("#rules-packageDays-error")!.textContent).toBe("Enter at least 1.");
    await type(document.querySelector<HTMLInputElement>("#rules-packageDays")!, "1.5");
    expect(document.querySelector("#rules-packageDays-error")!.textContent).toBe("Enter a whole number.");
  });

  it("keeps a draft when the rules change on another screen and offers Load current rules", async () => {
    await render();
    await type(document.querySelector<HTMLInputElement>("#rules-fullRefund")!, "14");
    // A switch moves the revision but not the rules: the draft quietly follows it.
    serve({ revision: 4 });
    await render();
    expect(document.querySelector('[data-testid="rules-stale"]')).toBeNull();
    serve({ revision: 5, terms: { ...DEFAULT_TERMS, voucherValidityDays: 90 } });
    await render();
    expect(document.querySelector('[data-testid="rules-stale"]')!.textContent).toContain("These rules changed on another screen.");
    expect(document.querySelector<HTMLInputElement>("#rules-fullRefund")!.value).toBe("14");
    // Saving now is refused by the server; the dialog says so.
    mutation("commerce/settings:updateRules").mockRejectedValueOnce(new ConvexError({ code: "STALE_ADJUSTMENT_REVISION", message: "This record changed." }));
    await click(byText("Save"));
    await click(byText("Correction", dialog()!));
    await click(byText("Save", dialog()!));
    expect(mutation("commerce/settings:updateRules").mock.calls[0][0]).toMatchObject({ expectedRevision: 4 });
    expect(dialog()!.querySelector('[data-testid="rules-refusal"]')!.textContent).toContain("This changed on another screen.");
    await click(byText("Cancel", dialog()!));
    await click(byText("Load current rules"));
    expect(document.querySelector<HTMLInputElement>("#rules-fullRefund")!.value).toBe("7");
    expect(document.querySelector<HTMLInputElement>("#rules-voucherDays")!.value).toBe("90");
    expect(document.querySelector('[data-testid="rules-stale"]')).toBeNull();
  });

  it("raises a switch, and lowers one with a ready reason", async () => {
    serve({ sale: switches({ vouchers: "everyone" }) });
    await render();
    await click(byText("Managers only", row("products")));
    expect(dialog()!.textContent).toContain("Switch Products to Managers only?");
    await click(byText("Desk rehearsal", dialog()!));
    await click(byText("Switch to Managers only", dialog()!));
    expect(mutation("commerce/settings:updateRules")).toHaveBeenLastCalledWith({ expectedRevision: 3, clientKey: expect.any(String), reason: "Desk rehearsal", switches: { products: "managers" } });

    // Lowering is rollback step 1: the reason is filled in and it says what keeps working.
    await click(byText("Off", row("vouchers")));
    expect(dialog()!.textContent).toContain("What was already sold keeps working");
    await click(byText("Switch to Off", dialog()!));
    expect(mutation("commerce/settings:updateRules")).toHaveBeenLastCalledWith({ expectedRevision: 3, clientKey: expect.any(String), reason: "Stop selling for now", switches: { vouchers: "off" } });
  });

  it("retries a raise whose answer was lost with the same request key, and says when another screen was first", async () => {
    await render();
    const update = mutation("commerce/settings:updateRules");
    update.mockRejectedValueOnce(new Error("Connection lost"));
    await click(byText("Everyone", row("products")));
    await click(byText("Going live", dialog()!));
    await click(byText("Switch to Everyone", dialog()!));
    expect(dialog()!.querySelector('[data-testid="rules-refusal"]')!.textContent).toBe("Couldn't save. Nothing was changed. Try again.");
    await click(byText("Switch to Everyone", dialog()!));
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1][0]).toEqual(update.mock.calls[0][0]);
    expect(update.mock.calls[0][0]).toEqual({ expectedRevision: 3, clientKey: expect.any(String), reason: "Going live", switches: { products: "everyone" } });
    expect(dialog()).toBeNull();
    update.mockRejectedValueOnce(new ConvexError({ code: "STALE_ADJUSTMENT_REVISION", message: "x" }));
    await click(byText("Managers only", row("vouchers")));
    await click(byText("Desk rehearsal", dialog()!));
    await click(byText("Switch to Managers only", dialog()!));
    expect(dialog()!.querySelector('[data-testid="rules-refusal"]')!.textContent).toContain("This changed on another screen.");
    expect(update.mock.calls[2][0].clientKey).not.toBe(update.mock.calls[0][0].clientKey);
  });

  it("lists the tills with this device marked, and retires a replaced one once its payments are finished", async () => {
    localStorage.setItem("checkout.tillId", "till1");
    serve({ tills: [{ tillId: "till2", label: "Till 0000BBBB", since: 1_763_700_000_000 }, TILL], more: true });
    await render();
    const tills = document.querySelector<HTMLElement>('[data-testid="checkout-tills"]')!;
    const rows = [...tills.querySelectorAll("li")].map((node) => node.textContent);
    expect(rows[0]).toContain("Till 0000BBBB");
    expect(rows[0]).not.toContain("This device");
    expect(rows[1]).toContain("Till 0000AAAA");
    expect(rows[1]).toContain("This device");
    // The till in use can't be retired from its own screen: it could never take payment again.
    expect(byText("Retire till", tills.querySelectorAll("li")[1])).toBeUndefined();
    expect(tills.textContent).toContain("Only the 32 newest tills are listed.");
    const retire = mutation("commerce/tills:retire");
    retire.mockRejectedValueOnce(new ConvexError({ code: "PAYMENTS_STILL_OPEN", message: "x" }));
    await click(byText("Retire till", tills));
    expect(dialog()!.textContent).toContain("Retire Till 0000BBBB?");
    expect(dialog()!.textContent).toContain("this can't be undone");
    await click(byText("Retire till", dialog()!));
    expect(dialog()!.querySelector('[data-testid="rules-refusal"]')!.textContent).toBe("Finish this till's open payments first.");
    await click(byText("Retire till", dialog()!));
    expect(retire).toHaveBeenLastCalledWith({ tillId: "till2", reason: "Browser or device replaced" });
    expect(dialog()).toBeNull();
    serve({ tills: [] });
    await render();
    expect(tills.textContent).toContain("No till yet.");
  });
});

describe("Settings › Checkout rules, History", () => {
  it("lists each change with who, why and every rule before → after, and reads nothing before the first change", async () => {
    await render();
    expect(state.calls.some((call) => call.name === "commerce/history:staffPage" && call.args !== "skip")).toBe(false);
    expect(document.querySelector('[data-testid="rules-history"]')!.textContent).toContain("Nothing recorded yet");
    act(() => root.unmount());
    root = createRoot(host);
    serve({ settingsId: "settings1" });
    state.pages["commerce/history:staffPage"] = [
      { entryId: "a2", at: 1_763_700_000_000, fact: { key: "rulesChanged" }, balance: null,
        staff: { actorName: "Owner", reason: "other", reasonText: "Adviser's advice" },
        changes: [
          { field: "refundDueDays.card", before: 45, after: 30 },
          { field: "allowSessionTransfer", before: true, after: false },
          { field: "saleSwitches.vouchers", before: "off", after: "managers" },
        ] },
      { entryId: "a1", at: 1_763_600_000_000, fact: { key: "checkoutPaused" }, balance: null,
        staff: { actorName: "Ploy", reason: "other", reasonText: "Payments update" }, changes: [] },
    ];
    await render();
    const call = state.calls.find((item) => item.name === "commerce/history:staffPage" && item.args !== "skip");
    expect(call!.args).toEqual({ target: { targetType: "settings", targetId: "settings1" } });
    const entries = [...document.querySelectorAll('[data-testid="history-entry"]')].map((node) => node.textContent);
    expect(entries[0]).toContain("Checkout rules changed");
    expect(entries[0]).toContain("Refund due · card: 45 days → 30 days");
    expect(entries[0]).toContain("Passing sessions on: Allowed, with the owner's consent → Not allowed");
    expect(entries[0]).toContain("Gift vouchers: Off → Managers only");
    expect(entries[0]).toContain("Adviser's advice");
    expect(entries[0]).not.toContain("Other");
    expect(entries[1]).toContain("Checkout paused");
  });
});

describe("Settings › Checkout rules, other roles", () => {
  it("lets a manager retire a till and read the rules, switches and History without changing them", async () => {
    role = "manager";
    serve({ revision: 6, sale: switches({ products: "managers" }), settingsId: "settings1" });
    await render();
    const read = state.calls.filter((call) => call.args !== "skip").map((call) => call.name);
    expect(new Set(read)).toEqual(new Set(["commerce/settings:getRules", "commerce/tills:list", "commerce/history:staffPage", "pos/memberships:listPlans", "pos/loyalty:program"]));
    expect(byText("Set up points")).toBeUndefined();
    expect(row("products").querySelectorAll("button")).toHaveLength(0);
    expect(row("products").textContent).toContain("Managers only");
    // The rules show read-only, with no way to save.
    expect(document.querySelector<HTMLInputElement>("#rules-fullRefund")!.readOnly).toBe(true);
    expect(document.querySelector('[data-testid="terms-form"]')!.textContent).toContain("Only the owner can change these rules.");
    expect(document.querySelector('[data-testid="rules-history"]')).not.toBeNull();
    await type(document.querySelector<HTMLInputElement>("#rules-fullRefund")!, "9");
    expect(document.querySelector('[data-testid="rules-save-bar"]')).toBeNull();
    await click(byText("Retire till"));
    await click(byText("Retire till", dialog()!));
    expect(mutation("commerce/tills:retire")).toHaveBeenCalledWith({ tillId: "till1", reason: "Browser or device replaced" });
  });

  it("shows a cashier nothing and reads nothing", async () => {
    role = "cashier";
    await render();
    expect(host.textContent).toBe("");
    expect(state.calls.filter((call) => call.args !== "skip")).toEqual([]);
  });
});
