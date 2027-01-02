// @vitest-environment happy-dom
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { firstOfNextMonth } from "convex/shared/staffPay/plans";
import {
  PAY_DEFAULTS,
  SYSTEM_GROUP_ID,
  type PayProgramme,
  type Rate,
} from "convex/shared/staffPay/programme";
import { resortTodayIso } from "convex/shared/time";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { PayGroupsTab } from "@/components/admin/staff-pay/PayGroupsTab";
import { PayLevelsTab } from "@/components/admin/staff-pay/PayLevelsTab";
import { PayRulesTab } from "@/components/admin/staff-pay/PayRulesTab";
import { ProfilePayPlan } from "@/components/admin/staff-pay/ProfilePayPlan";
import { RateEditor } from "@/components/admin/staff-pay/RateEditor";
import { hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { chooseOption } from "../support/select-field";

const backend = vi.hoisted(() => ({
  results: new Map<string, unknown>(),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  pages: new Map<string, unknown[]>(),
  fetch: vi.fn(),
}));

const fnName = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = fnName(ref);
    const value = backend.results.get(name);
    return typeof value === "function" ? value(args) : value;
  },
  usePaginatedQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return { results: [], status: "Exhausted", loadMore: vi.fn(), isLoading: false };
    const name = fnName(ref);
    return {
      results: backend.pages.get(name) ?? [],
      status: "Exhausted",
      loadMore: vi.fn(),
      isLoading: false,
    };
  },
  useConvex: () => ({
    query: (ref: unknown, args: unknown) => backend.fetch(fnName(ref), args),
  }),
  useMutation: (ref: unknown) => {
    const name = fnName(ref);
    if (!backend.mutations.has(name)) {
      backend.mutations.set(name, vi.fn().mockResolvedValue({ version: 2, rowId: "row-new" }));
    }
    return backend.mutations.get(name);
  },
}));

vi.mock("@/components/ui/date-picker", async () => {
  const { createElement: element } = await import("react");
  return {
    DatePicker: ({
      value,
      onValueChange,
      ...props
    }: {
      value?: string;
      onValueChange?: (value: string) => void;
      size?: string;
    }) =>
      element("input", {
        ...props,
        size: undefined,
        value: value ?? "",
        onChange: (event: { target: { value: string } }) => onValueChange?.(event.target.value),
      }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

const STAFF_ID = "k57kanya0001" as Id<"staff">;
const STAFF_ID_2 = "k57ying0002" as Id<"staff">;
const ROW_ID_1 = "row-plan-1" as Id<"staffPayPlans">;
const ROW_ID_SCHED = "row-plan-sched" as Id<"staffPayPlans">;

const NO_RATES = {
  service: { kind: "none" as const },
  product: { kind: "none" as const },
  package: { kind: "none" as const },
  session: { kind: "none" as const },
  stayAddon: { kind: "none" as const },
};

function sampleProgramme(overrides: Partial<PayProgramme> = {}): PayProgramme {
  return {
    levels: [
      { id: "therapist", name: "Therapist", metal: "silver", salary: 1_500_000, groupId: "therapist" },
      { id: "senior", name: "Senior", metal: "gold", salary: 1_800_000, groupId: "senior" },
    ],
    groups: [
      { id: SYSTEM_GROUP_ID, name: "No commission", system: true, rates: NO_RATES, overrides: [] },
      {
        id: "therapist",
        name: "Therapist",
        rates: {
          service: { kind: "percent", bps: 1_000 },
          product: { kind: "percent", bps: 1_000 },
          package: { kind: "percent", bps: 500 },
          session: { kind: "fixed", amount: 10_000 },
          stayAddon: { kind: "none" },
        },
        overrides: [],
      },
      {
        id: "senior",
        name: "Senior",
        rates: {
          service: { kind: "percent", bps: 1_500 },
          product: { kind: "percent", bps: 1_000 },
          package: { kind: "percent", bps: 800 },
          session: { kind: "fixed", amount: 15_000 },
          stayAddon: { kind: "percent", bps: 500 },
        },
        overrides: [],
      },
    ],
    rules: [
      {
        id: "therapist-senior",
        kind: "up",
        fromLevelId: "therapist",
        toLevelId: "senior",
        match: "all",
        months: 3,
        conditions: [
          { metric: "serviceSales", op: "gte", value: 6_000_000 },
          { metric: "rebookRate", op: "gte", value: 4_000 },
        ],
        groupChange: "auto",
      },
      {
        id: "keep-senior",
        kind: "keep",
        levelId: "senior",
        match: "all",
        graceMonths: 1,
        conditions: [{ metric: "serviceSales", op: "gte", value: 4_500_000 }],
      },
    ],
    challenges: [
      {
        id: "dec-packages",
        month: "2026-12",
        title: "Sell 5 packages",
        metric: "packagesSold",
        target: 5,
        amount: 100_000,
        who: { kind: "everyone" },
        mode: "each",
      },
    ],
    staffView: { selfView: false, leaderboard: "top3", leaderboardMetric: "rebookRate" },
    metrics: { rebookWindowDays: 60, lateCancelHours: 24 },
    ...overrides,
  };
}

function serveProgramme({
  version = 1,
  inForceVersion = 1,
  defaultsInUse = false,
  programme = sampleProgramme(),
  scheduled = [] as {
    version: number;
    effectiveFrom: string;
    effectiveAt: number;
    reason: string | null;
    changes: { path: string; before: string; after: string }[];
  }[],
  usage = { levels: { therapist: 2, senior: 0 }, groups: { therapist: 2, senior: 0, none: 1 } },
} = {}) {
  backend.results.set("services/pay/programme:current", {
    enabled: true,
    version,
    inForceVersion,
    programme,
    effectiveFrom: "2026-12-01",
    defaultsInUse,
    scheduled,
    usage,
  });
}

function serveTeam() {
  backend.results.set("services/pay/plans:team", [
    {
      staffId: STAFF_ID,
      name: "Kanya Srisuk",
      avatarUrl: null,
      color: "#c2410c",
      role: "Therapist",
      status: "active",
      hireDate: "2025-03-03",
      current: {
        levelId: "therapist",
        groupId: "therapist",
        followsLevel: true,
        salary: { kind: "monthly", amount: 1_500_000 },
        floor: null,
        latestRowId: ROW_ID_1,
        cancellations: 0,
        levelName: "Therapist",
        groupName: "Therapist",
      },
      next: null,
      loginEmail: "kanya@example.com",
    },
    {
      staffId: STAFF_ID_2,
      name: "Ying Panya",
      avatarUrl: null,
      color: "#0f766e",
      role: "Therapist",
      status: "active",
      hireDate: "2025-06-01",
      current: {
        levelId: "therapist",
        groupId: "therapist",
        followsLevel: true,
        salary: { kind: "monthly", amount: 1_500_000 },
        floor: null,
        latestRowId: null,
        cancellations: 0,
        levelName: "Therapist",
        groupName: "Therapist",
      },
      next: null,
      loginEmail: "ying@example.com",
    },
  ]);
}

function serveStaffPlan({
  latestRowId = ROW_ID_1 as Id<"staffPayPlans"> | null,
  cancellations = 0,
  salary = { kind: "monthly" as const, amount: 1_500_000 },
  floor = null as number | null,
  scheduled = [] as {
    rowId: Id<"staffPayPlans">;
    effectiveFrom: string;
    recordedAt: number;
    change: Record<string, unknown>;
    source: "manual" | "rule" | "request";
    reason: string;
    writtenConsent: boolean;
    status: "active" | "cancelled";
    actor: string;
  }[],
} = {}) {
  const activeRow = latestRowId
    ? [
        {
          rowId: latestRowId,
          effectiveFrom: "2026-03-01",
          recordedAt: 1_700_000_000_000,
          change: { levelId: "therapist", salary },
          source: "manual" as const,
          reason: "Initial plan",
          writtenConsent: false,
          status: "active" as const,
          actor: "owner@example.com",
        },
      ]
    : [];
  backend.results.set("services/pay/plans:forStaff", {
    staff: {
      staffId: STAFF_ID,
      name: "Kanya Srisuk",
      avatarUrl: null,
      color: "#c2410c",
      role: "Therapist",
      status: "active",
      hireDate: "2025-03-03",
      loginEmail: "kanya@example.com",
    },
    current: {
      levelId: "therapist",
      groupId: "therapist",
      followsLevel: true,
      salary,
      floor,
      latestRowId,
      cancellations,
      levelName: "Therapist",
      groupName: "Therapist",
    },
    rows: [...scheduled, ...activeRow],
    scheduled,
  });
}

const render = (node: ReactNode) =>
  act(async () => {
    root.render(createElement(ConfirmProvider, null, node));
  });

const mutation = (name: string) => {
  if (!backend.mutations.has(name)) {
    backend.mutations.set(name, vi.fn().mockResolvedValue({ version: 2, rowId: "row-new" }));
  }
  return backend.mutations.get(name)!;
};

const byText = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent?.trim() === text);

const byTextIncludes = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent?.includes(text));

const click = async (node: Element | null | undefined) => {
  expect(node).toBeTruthy();
  await act(async () => {
    (node as HTMLElement).click();
  });
};

const typeValue = async (node: HTMLInputElement | null, value: string) => {
  expect(node).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node!.dispatchEvent(new Event("input", { bubbles: true }));
    node!.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

beforeEach(() => {
  backend.results.clear();
  backend.mutations.clear();
  backend.pages.clear();
  backend.fetch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("RateEditor", () => {
  it("keeps sensible values when switching % / ฿ / None and shows bounds limit messages", async () => {
    const seen: Rate[] = [];
    function Harness() {
      const [rate, setRate] = useState<Rate>({ kind: "percent", bps: 5_000 });
      return createElement(RateEditor, {
        rate,
        label: "Services",
        onChange: (next) => {
          seen.push(next);
          setRate(next);
        },
      });
    }
    await render(createElement(Harness));

    // At 50%, pressing increase announces limit message "50% at most"
    const raise = document.querySelector<HTMLButtonElement>('button[aria-label="Raise Services"]');
    await click(raise);
    expect(document.body.textContent).toContain("50% at most");

    // Switch to fixed ฿ -> starts at sensible ฿100 (10_000 satang)
    await click(byText("฿"));
    expect(seen.at(-1)).toEqual({ kind: "fixed", amount: 10_000 });

    // Switch to None -> { kind: "none" }
    await click(byText("None"));
    expect(seen.at(-1)).toEqual({ kind: "none" });
    expect(document.querySelector('button[aria-label="Raise Services"]')).toBeNull();

    // Switch back to % -> remembers previous 50% (5_000 bps)
    await click(byText("%"));
    expect(seen.at(-1)).toEqual({ kind: "percent", bps: 5_000 });
  });

  it("announces the fixed-rate upper bound message at ฿5,000", async () => {
    function Harness() {
      const [rate, setRate] = useState<Rate>({ kind: "fixed", amount: 500_000 });
      return createElement(RateEditor, { rate, label: "Sessions", onChange: setRate });
    }
    await render(createElement(Harness));
    await click(document.querySelector('button[aria-label="Raise Sessions"]'));
    expect(document.body.textContent).toContain("฿5,000 at most");
  });
});

describe("PayGroupsTab", () => {
  it("adds a package override by package ID alongside memberships and top-ups", async () => {
    serveProgramme();
    backend.pages.set("services/pay/programme:packageOptions", [{ _id: "pkg", name: "Renew" }]);
    backend.results.set("pos/memberships:listPlans", { plans: [{ _id: "plan", name: "Yearly", archived: false }] });
    await render(createElement(PayGroupsTab));
    await click(byTextIncludes("Therapist"));
    await click(byText("Add override"));
    await chooseOption(document.querySelector<HTMLElement>('[aria-label="Override sale type"]')!, "Packages & plans");
    await click(document.querySelector('[aria-label^="Override target"]'));
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map(option => option.textContent)).toEqual(expect.arrayContaining(["Renew", "Yearly", "Credit top-up"]));
    await click(options.find(option => option.textContent === "Renew"));
    expect(document.querySelector('[aria-label="Remove Renew"]')).toBeTruthy();
  });

  it("keeps the system group read-only", async () => {
    serveProgramme();
    await render(createElement(PayGroupsTab));

    expect(document.body.textContent).toContain("New staff start here");
    await click(byTextIncludes("No commission"));
    expect(document.body.textContent).toContain("Can’t be removed.");
    expect(document.querySelector('button[aria-label="Raise Services"]')).toBeNull();
  });

  it("requires a reason and start date to save rates, sends full programme with concurrency tokens, and Discard restores draft", async () => {
    const scheduledRow = {
      version: 4,
      effectiveFrom: "2027-02-01",
      effectiveAt: Date.now() + 30 * 86_400_000,
      reason: "Earlier review",
      changes: [{ path: "groups.senior.rates", before: "Service 15%", after: "Service 16%" }],
    };
    serveProgramme({ version: 5, inForceVersion: 3, scheduled: [scheduledRow] });
    const save = mutation("services/pay/programme:save");
    save.mockResolvedValue({ version: 6 });

    await render(createElement(PayGroupsTab));
    await click(byTextIncludes("Therapist"));

    // Raise Services rate from 10% to 11%
    await click(document.querySelector('button[aria-label="Raise Services"]'));
    expect(hasDirtyUnsavedGuard()).toBe(true);
    expect(document.body.textContent).toContain("Starts");
    expect(byText("Save rates")?.disabled).toBe(true);

    // Discard restores draft and hides Save rates
    await click(byText("Discard"));
    expect(byText("Save rates")).toBeUndefined();
    expect(hasDirtyUnsavedGuard()).toBe(false);

    // Edit again, enter reason, and save
    await click(document.querySelector('button[aria-label="Raise Services"]'));
    await click(byText("Yearly review"));
    expect(byText("Save rates")?.disabled).toBe(false);
    await click(byText("Save rates"));

    expect(save).toHaveBeenCalledTimes(1);
    const args = save.mock.calls[0]![0];
    expect(args.expectedVersion).toBe(5);
    expect(args.expectedInForce).toBe(3);
    expect(args.expectedScheduled).toEqual([4]);
    expect(args.reason).toBe("Yearly review");
    expect(args.effectiveFrom).toBe(firstOfNextMonth(resortTodayIso()));
    const savedTherapist = args.programme.groups.find((g: { id: string }) => g.id === "therapist");
    expect(savedTherapist.rates.service).toEqual({ kind: "percent", bps: 1_100 });
  });

  it("keeps unsaved rates when the owner cancels a row change", async () => {
    serveProgramme();
    await render(createElement(PayGroupsTab));
    await click(byTextIncludes("Therapist"));
    await click(document.querySelector('button[aria-label="Raise Services"]'));
    await click(byTextIncludes("Senior"));
    expect(document.body.textContent).toContain("Discard unsaved changes?");
    await click(byText("Keep editing"));
    expect(byText("Save rates")).toBeDefined();
    expect(hasDirtyUnsavedGuard()).toBe(true);
  });

  it("preserves stale draft tokens and blocks save if settings changed externally while editing", async () => {
    serveProgramme({ version: 2, inForceVersion: 2 });
    await render(createElement(PayGroupsTab));
    await click(byTextIncludes("Therapist"));
    await click(document.querySelector('button[aria-label="Raise Services"]'));
    await click(byText("Yearly review"));
    expect(byText("Save rates")?.disabled).toBe(false);

    // External update arrives on the subscription
    serveProgramme({ version: 3, inForceVersion: 3 });
    await render(createElement(PayGroupsTab));
    expect(document.body.textContent).toContain("These pay settings changed");
    expect(byText("Save rates")?.disabled).toBe(true);
  });

  it("renders scheduled changes with Cancel and shows Defaults in use once", async () => {
    const cancel = mutation("services/pay/programme:cancelScheduled");
    serveProgramme({
      defaultsInUse: true,
      scheduled: [
        {
          version: 7,
          effectiveFrom: "2027-01-01",
          effectiveAt: Date.now() + 30 * 86_400_000,
          reason: "New year rates",
          changes: [{ path: "groups.therapist.rates", before: "Service 10%", after: "Service 12%" }],
        },
      ],
    });
    await render(createElement(PayGroupsTab));

    const defaultsMatches = document.body.textContent?.match(/Defaults in use/g) ?? [];
    expect(defaultsMatches).toHaveLength(1);

    await click(byText("Cancel"));
    expect(cancel).toHaveBeenCalledWith({ version: 7 });
  });
});

describe("PayLevelsTab", () => {
  it("saves salary stepper changes instantly and Undo calls programme.undo", async () => {
    serveProgramme({ version: 2, inForceVersion: 2 });
    const save = mutation("services/pay/programme:save");
    const undo = mutation("services/pay/programme:undo");
    save.mockResolvedValue({ version: 3 });
    undo.mockResolvedValue(null);

    await render(createElement(PayLevelsTab));
    await click(byTextIncludes("Therapist"));
    await click(document.querySelector('button[aria-label="Raise Therapist salary"]'));

    expect(save).toHaveBeenCalledTimes(1);
    const args = save.mock.calls[0]![0];
    expect(args.expectedVersion).toBe(2);
    expect(args.expectedInForce).toBe(2);
    expect(args.expectedScheduled).toEqual([]);
    expect(args.reason).toBeUndefined();
    expect(args.programme.levels[0].salary).toBe(1_550_000);

    const undoButton = document.querySelector<HTMLButtonElement>('button[aria-label^="Undo "]');
    await click(undoButton);
    expect(undo).toHaveBeenCalledWith({ version: 3 });
  });

  it("treats changing an existing level's commission group as a money change with reason and start date", async () => {
    serveProgramme({ version: 4, inForceVersion: 4 });
    const save = mutation("services/pay/programme:save");
    save.mockResolvedValue({ version: 5 });

    await render(createElement(PayLevelsTab));
    await click(byTextIncludes("Therapist"));

    const groupToggle = document.querySelector('[aria-label="Therapist commission group"]')!;
    await click(byText("Senior", groupToggle));

    expect(save).not.toHaveBeenCalled();
    expect(byText("Save commission group")?.disabled).toBe(true);

    await click(byText("Yearly review"));
    await click(byText("Save commission group"));

    expect(save).toHaveBeenCalledTimes(1);
    const args = save.mock.calls[0]![0];
    expect(args.reason).toBe("Yearly review");
    expect(args.effectiveFrom).toBe(firstOfNextMonth(resortTodayIso()));
    expect(args.programme.levels[0].groupId).toBe("senior");
  });

  it("shows empty state and Defaults in use when there are no levels yet", async () => {
    serveProgramme({ programme: PAY_DEFAULTS, defaultsInUse: true, version: 0, inForceVersion: 0 });
    await render(createElement(PayLevelsTab));

    expect(document.body.textContent).toContain("No levels yet");
    expect(document.body.textContent).toContain("Defaults in use");
    expect(byText("Add a level")).toBeTruthy();
  });
});

describe("PayRulesTab, ChallengesSection, and StaffViewSection", () => {
  it("notes checks after the 3rd, edits conditions (blocking removal of the last one), all/any, months and auto/ask", async () => {
    serveProgramme({ version: 1, inForceVersion: 1 });
    serveTeam();
    const save = mutation("services/pay/programme:save");
    let nextVersion = 2;
    save.mockImplementation(() => Promise.resolve({ version: nextVersion++ }));

    await render(createElement(PayRulesTab));
    expect(document.body.textContent).toContain("after the 3rd");

    await click(byTextIncludes("Therapist → Senior"));

    // Remove one of two conditions -> succeeds
    await click(document.querySelector('button[aria-label="Remove Rebook rate"]'));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].programme.rules[0].conditions).toHaveLength(1);

    // Remaining single condition cannot be removed
    const lastRemove = document.querySelector<HTMLButtonElement>('button[aria-label="Remove Service sales"]');
    expect(lastRemove?.disabled).toBe(true);

    // Add a metric chip back (shows "· needs seller" for Retail sales)
    expect(document.body.textContent).toContain("· needs seller");
    await click(byTextIncludes("Add-on rate"));
    expect(save.mock.calls.at(-1)![0].programme.rules[0].conditions).toHaveLength(2);

    // Switch all -> any, raise months, switch auto -> ask
    await click(byText("Any of these"));
    expect(save.mock.calls.at(-1)![0].programme.rules[0].match).toBe("any");

    await click(document.querySelector('button[aria-label="More months"]'));
    expect(save.mock.calls.at(-1)![0].programme.rules[0].months).toBe(4);

    await click(byText("Ask me first"));
    expect(save.mock.calls.at(-1)![0].programme.rules[0].groupChange).toBe("ask");
  });

  it("disables team mode for rate metrics and requires a reason for challenge bonus amount", async () => {
    serveProgramme({ version: 1, inForceVersion: 1 });
    serveTeam();
    const save = mutation("services/pay/programme:save");
    save.mockResolvedValue({ version: 2 });

    await render(createElement(PayRulesTab));
    await click(byTextIncludes("Sell 5 packages"));

    // For packagesSold (additive), Team total is enabled
    const teamButton = byText("Team total");
    expect(teamButton?.disabled).toBe(false);

    // Switch metric to Rebook rate (non-additive) -> Team total becomes disabled
    const metricTrigger = document.querySelector<HTMLElement>('[aria-label="Challenge metric"]')!;
    await chooseOption(metricTrigger, "Rebook rate");
    expect(byText("Team total")?.disabled).toBe(true);

    // Discard and reopen to test bonus amount alone requiring a reason
    await click(byText("Discard"));
    await click(byTextIncludes("Sell 5 packages"));
    await click(document.querySelector('button[aria-label="Raise bonus"]'));
    expect(byText("Save bonus")?.disabled).toBe(true);

    await click(byText("Monthly target"));
    expect(byText("Save bonus")?.disabled).toBe(false);
    await click(byText("Save bonus"));

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].reason).toBe("Monthly target");
    expect(save.mock.calls[0]![0].programme.challenges[0].amount).toBe(110_000);
  });

  it("saves What staff see switches without a reason", async () => {
    serveProgramme({ version: 1, inForceVersion: 1 });
    serveTeam();
    const save = mutation("services/pay/programme:save");
    let nextVersion = 2;
    save.mockImplementation(() => Promise.resolve({ version: nextVersion++ }));

    await render(createElement(PayRulesTab));

    const selfViewSwitch = document.querySelector<HTMLInputElement>('input[aria-label="Staff can see their own pay (My pay)"]')!;
    await click(selfViewSwitch);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].reason).toBeUndefined();
    expect(save.mock.calls[0]![0].programme.staffView.selfView).toBe(true);

    await click(byText("Team totals only"));
    expect(save.mock.calls.at(-1)![0].reason).toBeUndefined();
    expect(save.mock.calls.at(-1)![0].programme.staffView.leaderboard).toBe("team");
  });
});

describe("ProfilePayPlan", () => {
  it("requires a reason for salary changes and written consent when lowering salary, sending expectedCancellations", async () => {
    serveProgramme();
    serveStaffPlan({ latestRowId: ROW_ID_1, cancellations: 2, salary: { kind: "monthly", amount: 1_500_000 } });
    const setPlan = mutation("services/pay/plans:set");

    await render(createElement(ProfilePayPlan, { staffId: STAFF_ID }));
    await click(byTextIncludes("Salary"));

    const amountInput = document.querySelector<HTMLInputElement>("#plan-salary-amount");
    await typeValue(amountInput, "12000");

    // Lowering salary reveals written consent checkbox and keeps Save disabled even with a reason
    expect(document.body.textContent).toContain("The employee agreed to this in writing");
    expect(document.body.textContent).toContain("The app never lowers salary on its own.");
    await click(byText("Yearly review"));
    expect(byText("Save")?.disabled).toBe(true);

    const consentCheckbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]:not([role="switch"])')!;
    await click(consentCheckbox);
    expect(byText("Save")?.disabled).toBe(false);
    await typeValue(amountInput, "11000");
    expect(consentCheckbox.checked).toBe(false);
    expect(byText("Save")?.disabled).toBe(true);
    await typeValue(amountInput, "12000");
    await click(consentCheckbox);

    await click(byText("Save"));
    expect(setPlan).toHaveBeenCalledWith({
      staffId: STAFF_ID,
      expectedLatestRowId: ROW_ID_1,
      expectedCancellations: 2,
      change: { salary: { kind: "monthly", amount: 1_200_000 } },
      effectiveFrom: firstOfNextMonth(resortTodayIso()),
      reason: "Yearly review",
      writtenConsent: true,
    });
  });

  it("cancels scheduled plan rows with a reason and surfaces server errors inline", async () => {
    serveProgramme();
    serveStaffPlan({
      scheduled: [
        {
          rowId: ROW_ID_SCHED,
          effectiveFrom: "2027-02-01",
          recordedAt: 1_750_000_000_000,
          change: { salary: { kind: "monthly", amount: 1_800_000 } },
          source: "manual",
          reason: "Planned raise",
          writtenConsent: false,
          status: "active",
          actor: "owner@example.com",
        },
      ],
    });
    const cancel = mutation("services/pay/plans:cancelScheduled");
    cancel.mockRejectedValueOnce(new ConvexError({ code: "SALARY_DECREASE_LATER", message: "A later salary change would then lower the salary." }));
    cancel.mockResolvedValueOnce(null);

    await render(createElement(ProfilePayPlan, { staffId: STAFF_ID }));
    expect(document.body.textContent).toContain("Scheduled changes");

    await click(byText("Cancel"));
    await click(byText("Changed mind"));
    await click(byText("Cancel change"));

    // First attempt fails -> error shown inline inside the row
    expect(document.body.textContent).toContain("A later salary change would then lower the salary.");

    // Second attempt succeeds
    await click(byText("Cancel change"));
    expect(cancel).toHaveBeenLastCalledWith({ rowId: ROW_ID_SCHED, reason: "Changed mind" });
  });

  it("saves hire date instantly without a reason and shows server errors inline", async () => {
    serveProgramme();
    serveStaffPlan();
    const setHireDate = mutation("services/pay/plans:setHireDate");
    setHireDate.mockRejectedValueOnce(new ConvexError({ code: "INVALID_HIRE_DATE", message: "Pick a start date between 1 Jan 1990 and today." }));
    setHireDate.mockResolvedValueOnce(null);

    await render(createElement(ProfilePayPlan, { staffId: STAFF_ID }));
    await click(byTextIncludes("Started"));

    const hireInput = document.querySelector<HTMLInputElement>('input[aria-label="Hire date"]');
    await typeValue(hireInput, "2024-06-15");
    await click(byText("Save"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Pick a start date between 1 Jan 1990 and today.");

    await click(byText("Save"));
    expect(setHireDate).toHaveBeenLastCalledWith({ staffId: STAFF_ID, hireDate: "2024-06-15" });
  });

  it("detects stale plan tokens when cancellations change while editing", async () => {
    serveProgramme();
    serveStaffPlan({ latestRowId: ROW_ID_1, cancellations: 0 });
    await render(createElement(ProfilePayPlan, { staffId: STAFF_ID }));

    await click(byTextIncludes("Salary"));
    await typeValue(document.querySelector<HTMLInputElement>("#plan-salary-amount"), "17000");
    await click(byText("Yearly review"));
    expect(byText("Save")?.disabled).toBe(false);

    // Another session cancels a scheduled row -> cancellations count bumps while draft is open
    serveStaffPlan({ latestRowId: ROW_ID_1, cancellations: 1 });
    await render(createElement(ProfilePayPlan, { staffId: STAFF_ID }));
    expect(document.body.textContent).toContain("This pay plan changed");
    expect(byText("Save")?.disabled).toBe(true);
    await click(byText("Load current plan"));
    expect(document.querySelector<HTMLInputElement>("#plan-salary-amount")?.value).toBe("15000");
    expect(document.body.textContent).not.toContain("This pay plan changed");
  });

  it("resets draft state when staffId changes and compares future salary edits against the plan at effectiveFrom", async () => {
    serveProgramme();
    const scheduledRaise = {
      rowId: ROW_ID_SCHED,
      effectiveFrom: "2027-01-01",
      recordedAt: Date.parse("2026-12-10T00:00:00Z"),
      status: "active" as const,
      source: "manual" as const,
      reason: "New year raise",
      writtenConsent: false,
      actor: "owner@example.com",
      change: { salary: { kind: "monthly" as const, amount: 1_800_000 } },
    };
    serveStaffPlan({ scheduled: [scheduledRaise] });
    await render(createElement(ProfilePayPlan, { staffId: STAFF_ID }));

    // Open Salary, pick a date AFTER the 2027-01-01 raise to ฿18,000, keeping ฿15,000 -> this is a cut from ฿18k to ฿15k.
    await click(byTextIncludes("Salary"));
    await typeValue(document.querySelector<HTMLInputElement>('input[aria-label="Start date"]'), "2027-02-01");
    expect(document.body.textContent).toContain("agreed to this in writing");

    // Switching to another staff member resets open row/draft cleanly.
    await render(createElement(ProfilePayPlan, { staffId: STAFF_ID_2 }));
    expect(document.querySelector("#plan-salary-amount")).toBeNull();
  });
});

describe("what a group's rates earn", () => {
  const treatment = () => document.querySelector('[data-slot="treatment-example"]');
  const pack = () => document.querySelector('[data-slot="package-example"]');
  const serveExamples = (units = 3) => {
    backend.results.set("services/admin:listServices", [
      { _id: "svc1", name: "Thai massage", category: "Massage", currency: "THB", status: "active", options: [{ durationMin: 60, price: 180_000 }] },
    ]);
    backend.results.set("commerce/packages:packages", { packages: [
      { packageId: "pkg1", name: "Thai pack", price: 450_000, onSale: true, parts: [{ kind: "session", units, serviceIds: ["svc1"], durationMins: [60] }] },
    ] });
  };

  it("asks for a treatment and a package only once a group is open, and draws nothing until they are here", async () => {
    serveProgramme();
    const services = vi.fn(), packages = vi.fn();
    backend.results.set("services/admin:listServices", services);
    backend.results.set("commerce/packages:packages", packages);
    await render(createElement(PayGroupsTab));
    expect(services).not.toHaveBeenCalled();
    expect(packages).not.toHaveBeenCalled();
    await click(byTextIncludes("Therapist"));
    expect(services).toHaveBeenCalled();
    expect(packages).toHaveBeenCalled();
    expect(treatment()).toBeNull();
    expect(pack()).toBeNull();
    expect(document.body.textContent).not.toContain("preview");
  });

  it("moves both with the rates being edited and says they are not saved", async () => {
    serveProgramme();
    serveExamples();
    await render(createElement(PayGroupsTab));
    await click(byTextIncludes("Therapist"));
    expect([...treatment()!.querySelectorAll("dl > div")].map((row) => row.textContent)).toEqual([
      "Thai massage · 60 min฿1,800", "10% discount−฿180", "VAT inside−฿105.98", "10% of ฿1,514.02฿151.40",
    ]);
    const drawn = () => pack()!.querySelector('[role="img"]')!;
    expect(drawn().getAttribute("aria-label")).toBe("Thai pack: ฿210.28 to the seller when it is sold, then ฿100 to the therapist at each of 3 visits.");
    expect(drawn().textContent).toBe("Sold+฿210.28sellerVisit 1+฿100therapistVisit 2+฿100Visit 3+฿100");

    await click(document.querySelector('button[aria-label="Raise Services"]'));
    expect(treatment()!.textContent).toContain("A treatment · preview, not saved");
    expect(treatment()!.textContent).toContain("11% of ฿1,514.02฿166.54");
    await click(document.querySelector('button[aria-label="Raise Prepaid sessions used"]'));
    expect(drawn().textContent).toContain("Visit 1+฿110");
    await click(byText("Discard"));
    expect(treatment()!.textContent).toContain("฿151.40");
    expect(document.body.textContent).not.toContain("preview");
  });

  it("puts the visits left of a long package in one last stop, to the same sum", async () => {
    serveProgramme();
    serveExamples(10);
    await render(createElement(PayGroupsTab));
    await click(byTextIncludes("Therapist"));
    expect(pack()!.querySelector('[role="img"]')!.textContent).toBe("Sold+฿210.28sellerVisit 1+฿100therapistVisit 2+฿100Visits 3–10+฿800");
  });
});
