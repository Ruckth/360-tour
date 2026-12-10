// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { getFunctionName, type FunctionReference } from "convex/server";
import { LIVE_POLICY_ERROR, mergeSiteSettings, SITE_DEFAULTS } from "convex/shared/siteSettings";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { staffAccessFor } from "./admin-shell-convex";

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  channelHealth: {
    channels: [
      {
        channel: "line",
        lastEventAt: Date.parse("2026-11-28T04:40:00Z"),
        lastRepliedAt: Date.parse("2026-11-28T04:39:00Z"),
        failed24h: 1,
        failed7d: 2,
        failedCapped: false,
        latestError: null as { at: number; message: string } | null,
      },
    ],
    ical: [],
  },
  serverConfig: { RESEND_API_KEY: true, OWNER_NOTIFICATION_EMAIL: true },
  tab: "business",
  update: vi.fn(),
  restore: vi.fn(),
  sendTestEmail: vi.fn(),
  reconcileDirectPanel: vi.fn(),
  confirm: vi.fn(),
  guestPayments: null as null | Record<string, unknown>,
  updateGuestPayments: vi.fn(),
  confirmEmbeddedProof: vi.fn(),
}));

vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => state.confirm }));
vi.mock("convex/react", () => ({
  useAction: () => state.sendTestEmail,
  useQuery: (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref);
    if (name === "settings/settings:get") return state.settings;
    if (name === "settings/settings:channelHealth") return state.channelHealth;
    if (name === "settings/settings:serverConfig") return state.serverConfig;
    if (name === "settings/guestPayments:get") return state.guestPayments;
    return undefined;
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "settings/settings:restore") return state.restore;
    if (name === "commerce/paymentCutover:reconcileDirectPanel") return state.reconcileDirectPanel;
    if (name === "settings/guestPayments:update") return state.updateGuestPayments;
    if (name === "pos/onlinePayments:confirmEmbeddedPromptPayProof") return state.confirmEmbeddedProof;
    return state.update;
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePageSearchParams: () => new URLSearchParams(state.tab ? `tab=${state.tab}` : ""),
}));
vi.mock("@/components/admin/SetupChecklist", () => ({ SetupChecklistCard: () => null }));
vi.mock("@/components/admin/useChannelConfig", () => ({
  useChannelConfig: () => ({ state: "ready", channels: { line: { configured: true, vars: {} } }, checkedAt: Date.parse("2026-11-28T04:45:00Z"), retry: vi.fn() }),
}));
vi.mock("@/components/ui/time-picker", () => ({
  TimePicker: ({
    id,
    name,
    value,
    disabled,
    onValueChange,
  }: {
    id: string;
    name: string;
    value: string;
    disabled?: boolean;
    onValueChange: (value: string) => void;
  }) => createElement("input", { id, name, value, disabled, onChange: (e: { target: { value: string } }) => onValueChange(e.target.value) }),
}));

import { AdminSettingsView } from "@/components/admin/AdminSettingsView";
import { PaymentsCutover } from "@/components/admin/checkout-rules/PaymentsCutover";
import { GuestPaymentsSettings } from "@/components/admin/GuestPaymentsSettings";
import { restoredSwitchesNote } from "@/components/admin/WebsiteSettings";
import type { RulesView } from "@/components/admin/checkout-rules/use-checkout-rules";
import { StaffAccessProvider } from "@/components/admin/staff-access";

let root: Root;
let host: HTMLDivElement;

const render = (node: ReactNode) => act(async () => root.render(node));
const setInput = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.settings = {
    ...mergeSiteSettings(null),
    revision: 4,
    updatedAt: Date.parse("2026-11-28T03:00:00Z"),
    defaultOwnerNotificationEmail: "reception@example.com",
    defaultOwnerNotificationConfigured: true,
  };
  state.channelHealth.channels[0].latestError = null;
  state.tab = "business";
  state.update.mockReset().mockResolvedValue(null);
  state.restore.mockReset();
  state.sendTestEmail.mockReset();
  state.reconcileDirectPanel.mockReset().mockResolvedValue(null);
  state.confirm.mockReset().mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("AdminSettingsView workflows (M24, M25, M26, M31)", () => {
  it("M24: reviews concurrent local and server changes before replacing a dirty draft and retains draft on cancel", async () => {
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );
    const businessName = () => host.querySelector<HTMLInputElement>("#settings-business-businessName")!;
    const checkIn = () => host.querySelector<HTMLInputElement>("#settings-business-checkInTime")!;

    await setInput(businessName(), "My Local Draft Name");
    expect(businessName().value).toBe("My Local Draft Name");

    // Simulate another device updating checkInTime to 15:00 (revision 5).
    state.settings = { ...state.settings, checkInTime: "15:00", revision: 5 };
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );

    const alert = host.querySelector('[data-testid="stale-settings-alert"]')!;
    expect(alert.textContent).toContain("Review changes on another device");
    expect(alert.textContent).toContain("Check-in time");
    expect(alert.textContent).toContain("Current: 15:00 · Your draft: 14:00");
    expect(alert.textContent).toContain("Business name");
    expect(alert.textContent).toContain("Your draft: My Local Draft Name");

    // Cancel replacement: draft and old revision stay intact.
    state.confirm.mockResolvedValueOnce(false);
    const replaceBtn = () => [...alert.querySelectorAll("button")].find((b) => b.textContent?.includes("Replace my draft"))!;
    await act(async () => replaceBtn().click());
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Replace your draft with current settings?" }));
    expect(businessName().value).toBe("My Local Draft Name");
    expect(checkIn().value).toBe("14:00");

    const decision = Promise.withResolvers<boolean>();
    state.confirm.mockReturnValueOnce(decision.promise);
    await act(async () => replaceBtn().click());
    state.settings = { ...state.settings, checkInTime: "16:00", revision: 6 };
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );
    await act(async () => decision.resolve(true));
    expect(businessName().value).toBe("My Local Draft Name");
    expect(alert.textContent).toContain("Current: 16:00");

    // Confirm after reviewing the new revision.
    state.confirm.mockResolvedValueOnce(true);
    await act(async () => replaceBtn().click());
    expect(businessName().value).toBe(mergeSiteSettings(null).businessName);
    expect(checkIn().value).toBe("16:00");
    expect(host.querySelector('[data-testid="stale-settings-alert"]')).toBeNull();

    // Subsequent edit & save still passes expectedRevision: 6.
    await setInput(businessName(), "Updated After Review");
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 6 }));
  });

  it("M25: shows effective default email recipient for owners when blank, and source guidance without PII when unavailable or read-only", async () => {
    state.tab = "email";
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );
    expect(host.textContent).toContain("Effective default recipient: reception@example.com");

    // Typing an explicit override hides the blank-fallback note.
    const input = host.querySelector<HTMLInputElement>("#settings-email-ownerNotificationEmail")!;
    await setInput(input, "custom@example.com");
    expect(host.textContent).not.toContain("Effective default recipient:");

    // Clearing restores the effective recipient without saving.
    await setInput(input, "");
    expect(host.textContent).toContain("Effective default recipient: reception@example.com");
    expect(state.update).not.toHaveBeenCalled();

    // Missing env config shows source guidance.
    state.settings = { ...state.settings, defaultOwnerNotificationEmail: null, defaultOwnerNotificationConfigured: false };
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );
    expect(host.textContent).toContain("No default notification address is configured");
    expect(host.textContent).not.toContain("reception@example.com");

    // Read-only manager never sees recipient PII, only source guidance.
    state.settings = { ...state.settings, defaultOwnerNotificationEmail: "reception@example.com", defaultOwnerNotificationConfigured: true };
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("manager", "mgr@example.com") }, createElement(AdminSettingsView)),
    );
    expect(host.textContent).toContain("OWNER_NOTIFICATION_EMAIL");
    expect(host.textContent).not.toContain("reception@example.com");
  });

  it("confirms the saved test recipient, blocks a send from a dirty preview, and shows delivery errors", async () => {
    state.tab = "email";
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );
    const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === "Send test email")!;
    const sender = host.querySelector<HTMLInputElement>("#settings-email-fromName")!;
    await setInput(sender, "My sample sender");
    expect(host.textContent).toContain("From My sample sender");
    expect(button.disabled).toBe(true);
    await setInput(sender, "");
    expect(button.disabled).toBe(false);

    state.confirm.mockResolvedValueOnce(false);
    await act(async () => button.click());
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ description: "Send to reception@example.com using the saved email settings." }));
    expect(state.sendTestEmail).not.toHaveBeenCalled();

    state.sendTestEmail.mockResolvedValue({ ok: false, message: "The email provider rejected the sender." });
    await act(async () => button.click());
    expect(state.sendTestEmail).toHaveBeenCalledWith({ expectedRecipient: "reception@example.com" });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("The email provider rejected the sender.");
    expect(sender.value).toBe("");
  });

  it("M26: folds long channel failure details behind a Technical details disclosure while keeping summary and timestamp visible", async () => {
    state.tab = "channels";
    const longDetail = `Webhook delivery failed: HTTP 429 from the provider. ${"Trace segment ".repeat(35)}`;
    expect(longDetail.length).toBeGreaterThan(500);
    state.channelHealth.channels[0].latestError = {
      at: Date.parse("2026-11-28T04:40:00Z"),
      message: longDetail,
    };
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );

    expect(host.textContent).toContain("Latest error at");
    expect(host.textContent).toContain("Setup checked");
    expect(host.textContent).toContain("Webhook delivery failed");
    const details = host.querySelector("details")!;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent?.trim()).toBe("Technical details");
    expect(details.textContent).toContain("HTTP 429 from the provider.");
  });

  it("M31: groups booking timers with a joint summary and writes only chatQuoteValidityMinutes when only that field changes", async () => {
    state.tab = "bookingRules";
    await render(
      createElement(StaffAccessProvider, { access: staffAccessFor("owner", "owner@example.com") }, createElement(AdminSettingsView)),
    );
    expect(host.textContent).toContain("Reservation and chat timers");
    expect(host.textContent).toContain("Reservation held while awaiting payment");
    expect(host.textContent).toContain("Guest confirmation window for chat quotes");
    expect(host.textContent).toContain("Awaiting payment: 30 min · Chat quote confirmation: 15 min");

    const chatQuoteInput = host.querySelector<HTMLInputElement>("#settings-bookingRules-chatQuoteValidityMinutes")!;
    await setInput(chatQuoteInput, "25");
    expect(host.textContent).toContain("Awaiting payment: 30 min · Chat quote confirmation: 25 min");

    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(state.update).toHaveBeenCalledTimes(1);
    expect(state.update).toHaveBeenCalledWith({
      expectedRevision: 4,
      bookingRules: { chatQuoteValidityMinutes: 25 },
    });
  });
});

describe("PaymentsCutover open direct panel outcomes (M27)", () => {
  const baseView = (canRecord: boolean): RulesView => ({
    revision: 2,
    terms: {
      voucherDays: 180,
      packageDays: 180,
      serviceDiscountLimitPercent: 20,
      productDiscountLimitPercent: 20,
      manualDiscountNote: "always",
    } as unknown as RulesView["terms"],
    switches: { products: "off", vouchers: "off", sessionPackages: "off", mixedPackages: "off" },
    mode: "direct",
    paused: true,
    cutoverAt: null,
    tills: { acknowledged: [], pending: [] },
    directPanels: [
      {
        tillId: "till1" as Id<"tills">,
        tillKey: "default",
        panelKey: "panel-1",
        instanceId: "inst-1",
        revision: 3,
        orderId: "order1" as Id<"orders">,
        actor: "cashier1",
        actorEmail: "cashier@example.com",
        openedAt: Date.parse("2026-11-28T04:00:00Z"),
        instruction: { tenders: [{ method: "cash", amount: 50000 }] },
        receiptNumber: canRecord ? 1042 : null,
        canRecord,
        stale: false,
        receiptUsed: false,
      } as unknown as RulesView["directPanels"][number],
    ],
    canEdit: true,
    settingsId: null,
  });

  it("shows all three outcomes in button order, preserves eligibility and confirmation gates, and sends no mutation until chosen", async () => {
    const onSaved = vi.fn();
    await render(createElement(PaymentsCutover, { view: baseView(true), onSaved }));

    const row = host.querySelector('[data-testid="direct-panel-row"]')!;
    const dts = [...row.querySelectorAll("dt")].map((el) => el.textContent?.trim());
    const actionButtons = [...row.querySelectorAll("button")].map((el) => el.textContent?.trim());
    expect(dts).toEqual(["Recorded", "Nothing taken", "Collected · no receipt"]);
    expect(actionButtons).toEqual(["Recorded", "Nothing taken", "Collected · no receipt"]);
    expect(row.textContent).toContain("Close the payment panel using the existing receipt");
    expect(row.textContent).toContain("no money was received");
    expect(row.textContent).toContain("money received without a receipt");

    // All actions stay disabled until operator-stopped confirmation is checked.
    for (const btn of row.querySelectorAll("button")) expect(btn.disabled).toBe(true);
    expect(state.reconcileDirectPanel).not.toHaveBeenCalled();

    // Check confirmation, then click Recorded.
    const checkbox = row.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => checkbox.click());
    const buttons = [...row.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((b) => b.disabled)).toEqual([false, false, false]);

    await act(async () => buttons[0].click());
    expect(state.reconcileDirectPanel).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "recorded", stoppedPreviousOperator: true, expectedRevision: 3 }),
    );
    expect(onSaved).toHaveBeenCalled();

    // When canRecord is false, Recorded stays disabled even after confirmation and explains why.
    await render(createElement(PaymentsCutover, { view: baseView(false), onSaved }));
    const row2 = host.querySelector('[data-testid="direct-panel-row"]')!;
    expect(row2.textContent).toContain("Unavailable until an unused receipt");
    expect(row2.querySelectorAll<HTMLButtonElement>("button")[0].disabled).toBe(true);
    expect(row2.querySelectorAll<HTMLButtonElement>("button")[1].disabled).toBe(false);
    expect(row2.querySelectorAll<HTMLButtonElement>("button")[2].disabled).toBe(false);
  });
});

describe("GuestPaymentsSettings (W1a)", () => {
  const saved = {
    revision: 3, stayGuestTransfer: false, rememberGuestDetails: false, transferAccount: null, transferCheckHours: 24,
    stripeHostedPromptPay: false, stripePromptPayTrialEmail: null, stripePromptPayProof: null, updatedAt: null, updatedByEmail: null,
    guestOrderPay: false, guestPayPages: false, stripeEmbeddedPromptPay: false, stripeEmbeddedPromptPayTrialEmail: null, stripeEmbeddedPromptPayProof: null,
    readiness: { transfer: "needs_account", card: true, promptpay: "off", embeddedPromptpay: "off", promptPayProof: null, newStayHoldMinutes: 30 },
  };
  const field = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`)!;
  const save = () => act(async () => { host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(); });

  beforeEach(() => {
    state.guestPayments = saved;
    state.updateGuestPayments.mockReset().mockResolvedValue({ revision: 4 });
  });

  it("starts with every new way to pay off and saves the account without turning transfer on", async () => {
    await render(createElement(GuestPaymentsSettings));
    expect(host.textContent).toContain("Add the bank account to offer bank transfer.");
    expect(host.textContent).toContain("Card checkout stays on.");
    const switches = [...host.querySelectorAll<HTMLInputElement>('input[role="switch"], input[type="checkbox"]')];
    expect(switches.length).toBe(6);
    expect(host.textContent).toContain("Guests are not offered Thai QR.");
    expect(switches.every((input) => !input.checked)).toBe(true);
    await setInput(field("gp-bank"), "Kasikornbank");
    await setInput(field("gp-name"), "Resort Co., Ltd.");
    await setInput(field("gp-number"), "123-4-56789-0");
    await setInput(field("gp-hours"), "12");
    await save();
    expect(state.updateGuestPayments).toHaveBeenCalledWith({
      expectedRevision: 3, stayGuestTransfer: false, rememberGuestDetails: false, transferCheckHours: 12, stripeHostedPromptPay: false,
      guestOrderPay: false, guestPayPages: false, stripeEmbeddedPromptPay: false,
      transferAccount: { bankName: "Kasikornbank", accountName: "Resort Co., Ltd.", accountNumber: "123-4-56789-0" },
    });
    expect(host.textContent).toContain("Saved.");
  });

  it.each([
    ["on", "Guests can pay stays by bank transfer."],
    ["off", "Guests are not offered bank transfer."],
    ["till_mode", "while this till takes payments through the new payments panel"],
    ["no_branch", "until the resort’s main branch is set up"],
  ])("tells the owner what guests see when readiness is %s", async (transfer, text) => {
    state.guestPayments = { ...saved, stayGuestTransfer: transfer !== "off", readiness: { ...saved.readiness, transfer, card: false } };
    await render(createElement(GuestPaymentsSettings));
    expect(host.textContent).toContain(text);
    expect(host.textContent).toContain("Card checkout is not configured on this server.");
    if (transfer !== "on") expect(host.textContent).not.toContain("Guests can pay stays by bank transfer.");
  });

  it("shows the server refusal instead of a saved state", async () => {
    state.updateGuestPayments.mockRejectedValue(Object.assign(new Error("refused"), { data: "Save the bank account before turning on bank transfer." }));
    await render(createElement(GuestPaymentsSettings));
    await act(async () => { host.querySelector<HTMLInputElement>('input[aria-label="Offer bank transfer to guests"]')!.click(); });
    await save();
    expect(state.updateGuestPayments).toHaveBeenCalledWith(expect.objectContaining({ stayGuestTransfer: true, transferAccount: null }));
    expect(host.textContent).toContain("Save the bank account before turning on bank transfer.");
    expect(host.textContent).not.toContain("Saved.");
  });

  it("asks for a longer hold when Thai QR goes on, and confirms only a test payment still valid for the webhook version (W1a-2)", async () => {
    await render(createElement(GuestPaymentsSettings));
    await act(async () => { host.querySelector<HTMLInputElement>('input[aria-label="Offer Thai QR through Stripe"]')!.click(); });
    expect(host.textContent).toContain("set the unpaid booking hold to 60 minutes or more");
    await save();
    expect(state.updateGuestPayments).toHaveBeenCalledWith(expect.objectContaining({ stripeHostedPromptPay: true }));
    expect(state.updateGuestPayments.mock.calls[0][0]).not.toHaveProperty("confirmPromptPayProof");

    const proof = { paymentIntentId: "pi_trial", apiVersion: "2025-06-30.basil", amountMinor: 20000, provedAt: 1, confirmedAt: null, staleVersion: null };
    const trial = { ...saved, revision: 5, stripeHostedPromptPay: true, stripePromptPayTrialEmail: "owner@example.com",
      readiness: { ...saved.readiness, promptpay: "trial", promptPayProof: proof, newStayHoldMinutes: 60 } };
    state.guestPayments = trial;
    await render(createElement(GuestPaymentsSettings));
    expect(host.querySelector('[data-testid="promptpay-trial"]')?.textContent).toContain("owner@example.com");
    expect(host.querySelector('[data-testid="promptpay-proof"]')?.textContent).toBe("Test payment pi_trial of ฿200.00, refunded in full. Its Stripe webhook events came with API version 2025-06-30.basil.");
    expect(host.textContent).toContain("A new Stripe secret key, even on the same account, needs a new test payment");
    expect(host.textContent).not.toContain("set the unpaid booking hold");
    const confirm = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) => input.closest("label")?.textContent?.includes("pi_trial"))!;
    await act(async () => { confirm.click(); });
    await save();
    expect(state.updateGuestPayments).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 5, stripeHostedPromptPay: true, confirmPromptPayProof: true }));

    // A later stay event came with another webhook version: back to test, and nothing asks to change the endpoint.
    state.guestPayments = { ...trial, revision: 6, readiness: { ...trial.readiness, promptPayProof: { ...proof, staleVersion: "2026-11-18.endive" } } };
    await render(createElement(GuestPaymentsSettings));
    expect(host.textContent).toContain("Stripe now sends webhooks for this site with API version 2026-11-18.endive, not 2025-06-30.basil");
    expect(host.textContent).not.toMatch(/set the (stripe )?webhook endpoint/i);
    expect([...host.querySelectorAll("label")].some((label) => label.textContent?.includes("pi_trial"))).toBe(false);
  });

  it("saves the bill payment switches the owner turns on, and names the pay-page gate (WIRE-2b)", async () => {
    await render(createElement(GuestPaymentsSettings));
    expect(host.textContent).toContain("stops new online bill payments only");
    expect(host.textContent).toContain("pay-link tokens are hidden from the web host's logs");
    expect(host.textContent).toContain("Nothing sends pay links yet");
    expect(host.textContent).toContain("Bills paid online are not offered our own Thai QR screen.");
    expect(host.querySelector("#gp-embedded-proof")).toBeNull();
    for (const label of ["Let guests pay bills online", "Private pay pages for bills", "Offer our own Thai QR screen on bills"]) {
      await act(async () => { host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.click(); });
    }
    await save();
    expect(state.updateGuestPayments).toHaveBeenCalledWith(expect.objectContaining({
      expectedRevision: 3, guestOrderPay: true, guestPayPages: true, stripeEmbeddedPromptPay: true, stripeHostedPromptPay: false,
    }));
  });

  it("can't turn on our own Thai QR screen without Stripe", async () => {
    state.guestPayments = { ...saved, readiness: { ...saved.readiness, embeddedPromptpay: "needs_stripe" } };
    await render(createElement(GuestPaymentsSettings));
    expect(host.textContent).toContain("Stripe is not set up on this server, so bills cannot offer our own Thai QR screen.");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Offer our own Thai QR screen on bills"]')?.disabled).toBe(true);
  });

  it("confirms the embedded Thai QR test payment by its Stripe id, and shows the refusal (WIRE-2b)", async () => {
    state.confirmEmbeddedProof.mockReset().mockRejectedValueOnce(Object.assign(new Error("refused"), {
      data: "Pay a bill with our own Thai QR screen on this Stripe key first, then enter its Stripe payment id.",
    })).mockResolvedValueOnce({ confirmed: true });
    state.guestPayments = { ...saved, revision: 7, stripeEmbeddedPromptPay: true, stripeEmbeddedPromptPayTrialEmail: "owner@example.com",
      readiness: { ...saved.readiness, embeddedPromptpay: "trial" } };
    await render(createElement(GuestPaymentsSettings));
    expect(host.textContent).toContain("Our own Thai QR screen is in test.");
    expect(host.querySelector('[data-testid="embedded-trial"]')?.textContent).toContain("owner@example.com");
    const confirm = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Confirm test payment")!;
    expect(confirm().disabled).toBe(true);
    await setInput(field("gp-embedded-proof"), "  pi_embedded ");
    await act(async () => confirm().click());
    expect(state.confirmEmbeddedProof).toHaveBeenCalledWith({ paymentIntentId: "pi_embedded" });
    expect(host.textContent).toContain("Pay a bill with our own Thai QR screen on this Stripe key first");
    await act(async () => confirm().click());
    expect(state.confirmEmbeddedProof).toHaveBeenCalledTimes(2);
    expect(state.updateGuestPayments).not.toHaveBeenCalled();

    state.guestPayments = { ...state.guestPayments, revision: 8,
      stripeEmbeddedPromptPayProof: { configKey: "acct", paymentIntentId: "pi_embedded", amountMinor: 15000, provedAt: 1, confirmedBy: "owner@example.com" },
      readiness: { ...saved.readiness, embeddedPromptpay: "on" } };
    await render(createElement(GuestPaymentsSettings));
    expect(host.querySelector("#gp-embedded-proof")).toBeNull();
    expect(host.querySelector('[data-testid="embedded-proof"]')?.textContent).toBe("Confirmed with test payment pi_embedded of ฿150.00.");
  });
});

describe("Settings › Guest payments and Website, for owners only (WIRE-1a)", () => {
  const view = (role: "owner" | "manager") =>
    render(createElement(StaffAccessProvider, { access: staffAccessFor(role, `${role}@example.com`) }, createElement(AdminSettingsView)));
  const tabs = () => [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim());
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

  it("shows the owner both tabs and mounts the guest payment settings; a manager gets neither, even by address", async () => {
    state.tab = "guestPayments";
    state.guestPayments = {
      revision: 3, stayGuestTransfer: false, rememberGuestDetails: false, transferAccount: null, transferCheckHours: 24,
      stripeHostedPromptPay: false, stripePromptPayTrialEmail: null, stripePromptPayProof: null, updatedAt: null, updatedByEmail: null,
      guestOrderPay: false, guestPayPages: false, stripeEmbeddedPromptPay: false, stripeEmbeddedPromptPayTrialEmail: null, stripeEmbeddedPromptPayProof: null,
      readiness: { transfer: "needs_account", card: true, promptpay: "off", embeddedPromptpay: "off", promptPayProof: null, newStayHoldMinutes: 30 },
    };
    await view("owner");
    expect(tabs()).toEqual(expect.arrayContaining(["Guest payments", "Website"]));
    expect(host.textContent).toContain("Bank transfer for stays");

    await act(async () => root.unmount());
    root = createRoot(host);
    await view("manager");
    expect(tabs()).not.toContain("Guest payments");
    expect(tabs()).not.toContain("Website");
    expect(host.textContent).not.toContain("Bank transfer for stays");
    expect(host.querySelector("#settings-business-businessName")).not.toBeNull();
  });

  it("starts in demo with no all-in claim, and goes live only with the owner's own cancellation policy and confirmation", async () => {
    state.tab = "website";
    state.settings = { ...state.settings, cancellationPolicy: "  " };
    await view("owner");
    expect(host.textContent).toContain("Google reviews");
    expect(button("Demo")?.getAttribute("data-state")).toBe("on");
    expect(host.querySelector<HTMLInputElement>("#website-all-in")?.checked).toBe(false);
    await act(async () => button("Live")!.click());
    expect(host.textContent).toContain(LIVE_POLICY_ERROR);
    expect(button("Save")?.disabled).toBe(true);
    // The built-in demo text, which Settings shows until the owner saves a policy, isn't theirs.
    state.settings = { ...state.settings, cancellationPolicy: SITE_DEFAULTS.cancellationPolicy, demoDefaultFields: ["cancellationPolicy"] };
    await view("owner");
    expect(host.textContent).toContain(LIVE_POLICY_ERROR);
    expect(button("Save")?.disabled).toBe(true);

    // Saving the policy (revision 5) changes no switch, so the draft stays and carries the new revision.
    state.settings = { ...state.settings, cancellationPolicy: "Free cancellation up to 7 days before check-in.", demoDefaultFields: [], revision: 5 };
    await view("owner");
    expect(host.textContent).not.toContain(LIVE_POLICY_ERROR);
    expect(host.textContent).not.toContain("changed while you were editing");
    expect(button("Save")?.disabled).toBe(false);
    state.confirm.mockResolvedValueOnce(false);
    await act(async () => button("Save")!.click());
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: "Switch the website to live?", description: expect.stringContaining("Free cancellation up to 7 days before check-in."),
    }));
    expect(state.update).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLInputElement>("#website-all-in")!.click());
    await act(async () => button("Save")!.click());
    expect(state.update).toHaveBeenCalledWith({ expectedRevision: 5, switches: { siteMode: "live", allInRates: true, guestFaq: false, guestPolicyPanels: false } });
    expect(host.textContent).toContain("Saved.");
  });

  it("asks for the latest values only when someone else changed the switches", async () => {
    state.tab = "website";
    await view("owner");
    await act(async () => host.querySelector<HTMLInputElement>("#website-all-in")!.click());
    state.settings = { ...state.settings, allInRates: true, revision: 5 };
    await view("owner");
    expect(host.textContent).toContain("These switches changed while you were editing.");
    expect(button("Save")?.disabled).toBe(true);
    await act(async () => button("Load latest")!.click());
    expect(host.querySelector<HTMLInputElement>("#website-all-in")?.checked).toBe(true);
    expect(state.update).not.toHaveBeenCalled();
  });

  it("turns on the FAQ page and Good to know panels, both off at first (WIRE-2b)", async () => {
    state.tab = "website";
    await view("owner");
    const faq = host.querySelector<HTMLInputElement>("#website-faq")!;
    const panels = host.querySelector<HTMLInputElement>("#website-policy-panels")!;
    expect(faq.checked).toBe(false);
    expect(panels.checked).toBe(false);
    expect(button("Save")?.disabled).toBe(true);
    await act(async () => faq.click());
    await act(async () => panels.click());
    await act(async () => button("Save")!.click());
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.update).toHaveBeenCalledWith({ expectedRevision: 4, switches: { siteMode: "demo", allInRates: false, guestFaq: true, guestPolicyPanels: true } });
  });

  it("says when a restore also changes the FAQ page or Good to know panels", () => {
    const current = { siteMode: "demo", allInRates: false, guestFaq: true, guestPolicyPanels: false } as const;
    expect(restoredSwitchesNote({ guestFaq: false, guestPolicyPanels: true, allInRates: false }, current))
      .toBe(" It also turns off “FAQ page”. It also turns on “Good to know panels”.");
    expect(restoredSwitchesNote({ siteMode: "live", allInRates: true }, current))
      .toBe(" This also sets the guest website to Live. It also turns on “Nightly rates include VAT and service charge”.");
    expect(restoredSwitchesNote({ ...current }, current)).toBe("");
    expect(restoredSwitchesNote(null, current)).toBe("");
  });
});
