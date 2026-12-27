// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ failed: undefined as unknown, resend: vi.fn(), confirm: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: () => state.failed,
  useMutation: () => state.resend,
}));
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => state.confirm }));
import { GuestEmailDeliveryView } from "@/components/admin/GuestEmailDeliveryView";

const row = (patch: Record<string, unknown>) => ({
  id: "job", kind: "stay_confirmed", bookingId: "b1", guestName: "Maya", checkIn: "2027-01-12", recipient: "maya@example.com",
  issue: "The email provider refused it. Try again later.", attempts: 4, endedAt: Date.parse("2026-12-07T03:00:00Z"),
  canResend: true, needsProviderCheck: false, lastResend: null, ...patch,
});

let root: Root;
let host: HTMLDivElement;
const render = () => act(async () => root.render(createElement(GuestEmailDeliveryView)));
const sendAgain = () => act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent === "Send again")!.click(); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.resend.mockReset().mockResolvedValue(null);
  state.confirm.mockReset().mockResolvedValue(true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("GuestEmailDeliveryView (W5a-1)", () => {
  it("shows nothing while loading or with no failed emails", async () => {
    state.failed = undefined;
    await render();
    expect(host.innerHTML).toBe("");
    state.failed = [];
    await render();
    expect(host.innerHTML).toBe("");
  });

  it("lists each failed email with its fixed reason and resends it to the same job", async () => {
    state.failed = [row({ lastResend: { at: Date.parse("2026-12-07T04:00:00Z"), by: "desk@example.com" } })];
    await render();
    expect(host.textContent).toContain("Guest confirmation");
    expect(host.textContent).toContain("To maya@example.com");
    expect(host.textContent).toContain("The email provider refused it. Try again later.");
    expect(host.textContent).toContain("Last sent again by desk@example.com");
    await sendAgain();
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.resend).toHaveBeenCalledWith({ id: "job", providerChecked: false });
  });

  it("names a message of the notifications by what it tells the guest", async () => {
    state.failed = [row({ kind: "notification", message: "arrive" }), row({ id: "older", kind: "pre_arrival", message: null })];
    await render();
    expect(host.textContent).toContain("Arrival day");
    expect(host.textContent).toContain("Before arrival");
  });

  it("asks staff to check the provider first when the email may have arrived, and shows a refusal", async () => {
    state.failed = [row({ needsProviderCheck: true })];
    await render();
    state.confirm.mockResolvedValueOnce(false);
    await sendAgain();
    expect(state.resend).not.toHaveBeenCalled();
    state.resend.mockRejectedValueOnce(Object.assign(new Error("refused"), { data: "The booking no longer needs this email." }));
    await sendAgain();
    expect(state.resend).toHaveBeenCalledWith({ id: "job", providerChecked: true });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("The booking no longer needs this email.");
  });

  it("offers no resend once the booking no longer takes this email", async () => {
    state.failed = [row({ canResend: false, issue: "The address on the booking changed after this email was queued." })];
    await render();
    expect(host.querySelector("button")).toBeNull();
    expect(host.textContent).toContain("This email can no longer be sent again.");
  });
});
