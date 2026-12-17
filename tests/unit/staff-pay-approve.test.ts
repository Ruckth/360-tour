// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import type { PendingPayRequestItem } from "@/components/admin/staff-pay/ApproveLevelSheet";

const state = vi.hoisted(() => ({
  pending: undefined as { enabled: false } | { enabled: true; requests: PendingPayRequestItem[] } | undefined,
  approve: vi.fn(),
  decline: vi.fn(),
  push: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) =>
    getFunctionName(ref) === "services/pay/levels:pending" ? state.pending : undefined,
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "services/pay/levels:approve") return state.approve;
    if (name === "services/pay/levels:decline") return state.decline;
    return vi.fn();
  },
}));

vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  useRouter: () => ({ push: state.push, replace: vi.fn(), prefetch: vi.fn() }),
}));

import { PayRequests } from "@/components/admin/staff-pay/PayRequests";

const NONE = { kind: "none" } as const;
const RATES = {
  service: { kind: "percent", bps: 1200 } as const,
  product: NONE,
  package: NONE,
  session: { kind: "fixed", amount: 12_000 } as const,
  stayAddon: NONE,
};

function makeItem(over: Partial<PendingPayRequestItem> = {}): PendingPayRequestItem {
  return {
    request: {
      _id: "req_ying" as Id<"payChangeRequests">,
      _creationTime: 1,
      staffId: "staff_ying" as Id<"staff">,
      kind: "level_up",
      ruleId: "therapist-senior",
      fromLevelId: "therapist",
      toLevelId: "senior",
      effectiveFrom: "2027-01-01",
      months: [
        { month: "2026-09", values: { serviceSales: 6_420_000, rebookRate: 4_200, lateCancels: 0 }, met: true },
        { month: "2026-10", values: { serviceSales: 6_690_000, rebookRate: 4_500, lateCancels: 1 }, met: true },
        { month: "2026-11", values: { serviceSales: 6_130_000, rebookRate: 4_400, lateCancels: 0 }, met: true },
      ],
      groupChange: "auto",
      applied: true,
      salary: { current: 1_500_000, suggested: 1_800_000 },
      status: "pending",
      programmeVersion: 1,
      createdAt: 1,
    },
    staff: { name: "Ying Panya", avatarUrl: null, color: "#0f766e" },
    fromLevel: { id: "therapist", name: "Therapist", metal: "silver" },
    toLevel: { id: "senior", name: "Senior", metal: "gold", salary: 1_800_000 },
    group: {
      from: { id: "therapist", name: "Therapist", rates: RATES },
      to: { id: "senior", name: "Senior", rates: RATES },
      follows: true,
    },
    ruleMetrics: ["serviceSales", "rebookRate", "lateCancels"],
    monthsText: "Sep, Oct and Nov",
    monthsShortText: "Sep, Oct, Nov",
    startDate: "2027-01-01",
    liveSalary: 1_500_000,
    ...over,
  };
}

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.pending = undefined;
  state.approve.mockReset().mockResolvedValue({ effectiveFrom: "2027-01-01", salaryChanged: true, salary: 1_800_000 });
  state.decline.mockReset().mockResolvedValue(null);
  state.push.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = (node: ReactNode = createElement(PayRequests)) => act(async () => root.render(node));
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const buttonByText = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent?.includes(text));
const setInputValue = async (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

describe("PayRequests and ApproveLevelSheet", () => {
  it("hides Needs you when staff pay is off or nothing is pending", async () => {
    state.pending = { enabled: false };
    await render();
    expect(document.querySelector('[aria-label="Needs you"]')).toBeNull();

    state.pending = { enabled: true, requests: [] };
    await render();
    expect(document.querySelector('[aria-label="Needs you"]')).toBeNull();
  });

  it("keeps the original automatic level date when late salary approval moves to the next month", async () => {
    state.pending = { enabled: true, requests: [makeItem({ startDate: "2027-02-01" })] };
    await render();
    const row = document.querySelector<HTMLButtonElement>('[aria-label="Needs you"] [data-slot="row-action"]')!;
    expect(row.textContent).toContain("Senior from 1 Jan");
    await act(async () => row.click());
    expect(dialog()!.textContent).toContain("The level change took effect on 1 Jan 2027. A raise approved now starts on 1 Feb 2027.");
  });

  it("opens the sheet from the Needs-you row, enforces min salary on the stepper, and approves with salary and reason", async () => {
    const item = makeItem();
    state.pending = { enabled: true, requests: [item] };
    await render();

    const rowBtn = document.querySelector<HTMLButtonElement>('[aria-label="Needs you"] [data-slot="row-action"]')!;
    expect(rowBtn.textContent).toContain("Ying met the rule for Senior");
    expect(rowBtn.textContent).toContain("Senior from 1 Jan · salary waits for you");
    expect(dialog()).toBeNull();

    await act(async () => rowBtn.click());
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain("Ying reached Senior");
    expect(dialog()!.textContent).toContain("September");
    expect(dialog()!.textContent).toContain("Automatic");
    expect(dialog()!.textContent).toContain("If you wait, the commission group still moves on 1 Jan. The salary stays at ฿15,000 until you decide.");

    // Step down 6 times from ฿18,000 to ฿15,000 (step ฿500 = 50,000 satang).
    const lower = document.querySelector<HTMLButtonElement>('button[aria-label="Lower new salary"]')!;
    const raise = document.querySelector<HTMLButtonElement>('button[aria-label="Raise new salary"]')!;
    for (let i = 0; i < 6; i++) {
      await act(async () => lower.click());
    }
    expect(dialog()!.textContent).toContain("฿15,000 → ฿15,000 a month");
    // Cannot go below current salary (฿15,000): decrease button soft-disables and explains why on click.
    expect(lower.getAttribute("aria-disabled")).toBe("true");
    await act(async () => lower.click());
    expect(dialog()!.textContent).toContain("Can't go below the current salary");
    expect(dialog()!.textContent).toContain("฿15,000 → ฿15,000 a month");

    // Raise twice to ฿16,000 and approve using the accessible confirm fallback.
    await act(async () => raise.click());
    await act(async () => raise.click());
    expect(dialog()!.textContent).toContain("฿15,000 → ฿16,000 a month");

    state.approve.mockResolvedValue({ effectiveFrom: "2027-01-01", salaryChanged: true, salary: 1_600_000 });
    await act(async () => buttonByText("Use a confirm button instead")!.click());
    await act(async () => buttonByText("Confirm approve Senior")!.click());

    expect(state.approve).toHaveBeenCalledWith({
      requestId: item.request._id,
      salary: 1_600_000,
      reason: "Rule met: Sep, Oct, Nov",
    });
    expect(dialog()).toBeNull();
    const toast = document.querySelector('[data-testid="toast"]')!;
    expect(toast.textContent).toContain("Ying is Senior from 1 Jan 2027. Salary ฿16,000 approved.");
    expect(toast.textContent).not.toContain("Undo");
    expect(toast.textContent).toContain("View profile");
  });

  it("requires a reason before declining a request", async () => {
    const item = makeItem();
    state.pending = { enabled: true, requests: [item] };
    await render();

    await act(async () => document.querySelector<HTMLButtonElement>('[data-slot="row-action"]')!.click());
    await act(async () => buttonByText("Decline")!.click());
    expect(document.querySelector('[data-testid="decline-level-panel"]')).not.toBeNull();

    // Empty reason refuses and does not call decline.
    await act(async () => buttonByText("Confirm decline")!.click());
    expect(state.decline).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("Give a reason to decline.");

    const reasonInput = document.getElementById("decline-level-reason") as HTMLInputElement;
    await setInputValue(reasonInput, "Wait for annual review");
    await act(async () => buttonByText("Confirm decline")!.click());

    expect(state.decline).toHaveBeenCalledWith({
      requestId: item.request._id,
      reason: "Wait for annual review",
    });
    expect(dialog()).toBeNull();
  });

  it("renders the step-down variant without a salary row and with step-down hold label", async () => {
    const base = makeItem();
    const stepDown = makeItem({
      request: {
        ...base.request,
        _id: "req_somsri" as Id<"payChangeRequests">,
        staffId: "staff_somsri" as Id<"staff">,
        kind: "step_down",
        ruleId: "keep-senior",
        fromLevelId: "senior",
        toLevelId: "therapist",
        months: [
          { month: "2026-10", values: { serviceSales: 3_000_000 }, met: false },
          { month: "2026-11", values: { serviceSales: 3_200_000 }, met: false },
        ],
        groupChange: "ask",
        applied: false,
        salary: null,
      },
      staff: { name: "Somsri Chai", avatarUrl: null, color: "#9333ea" },
      fromLevel: { id: "senior", name: "Senior", metal: "gold" },
      toLevel: { id: "therapist", name: "Therapist", metal: "silver", salary: 1_500_000 },
      ruleMetrics: ["serviceSales"],
      monthsText: "Oct and Nov",
      monthsShortText: "Oct, Nov",
      liveSalary: 1_800_000,
    });

    state.pending = { enabled: true, requests: [stepDown] };
    await render();

    const rowBtn = document.querySelector<HTMLButtonElement>('[data-slot="row-action"]')!;
    expect(rowBtn.textContent).toContain("Somsri is below the Senior keep bar");

    await act(async () => rowBtn.click());
    expect(dialog()!.textContent).toContain("Somsri is below Senior");
    expect(dialog()!.textContent).toContain("Hold to step down to Therapist");
    expect(dialog()!.textContent).toContain("On approval");
    expect(dialog()!.textContent).not.toContain("If you wait, the commission group still moves");
    expect(document.querySelector('button[aria-label="Lower new salary"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Raise new salary"]')).toBeNull();

    // Closing with Not now leaves mutations uncalled.
    await act(async () => buttonByText("Not now")!.click());
    expect(dialog()).toBeNull();
    expect(state.approve).not.toHaveBeenCalled();
    expect(state.decline).not.toHaveBeenCalled();
  });
});
