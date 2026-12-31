// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { adminNavFor, adminPageAllowed } from "@/components/admin/admin-access";
import type { AskAiChange, AskAiTask } from "@/components/admin/ask-ai/ask-ai-types";
import { ADMIN_NAV, ADMIN_TAB_BAR } from "@/components/admin/admin-routes";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { AskAiView, columnCards } from "@/components/admin/ask-ai/AskAiView";
import { listedChanges, recentStatus } from "@/components/admin/ask-ai/RecentChanges";
import { toAskAiChange } from "@/components/admin/ask-ai/use-ask-ai";
import { serverView } from "../support/ask-ai-view";
import en from "../../messages/commerce/en.json";

/* Ask AI page · the owner gate, the Tasks menu, Recent changes and the nav item. */

const mocks = vi.hoisted(() => ({
  changes: [] as unknown[],
  /** Older than 30 days but still undoable (the `openPastWindow` query). */
  older: [] as unknown[],
  /** Changes opened by id (the `get` query). */
  byId: {} as Record<string, unknown>,
  tasks: [] as unknown[],
  /** Every read and write hook the page set up, so a gate can prove it set up none. */
  reads: vi.fn(),
  writes: vi.fn(),
  /** Turns a page-model change into the server's view of it (set below, once the helpers exist). */
  convert: (change: unknown): unknown => change,
  prepare: vi.fn(async (args: unknown) => { void args; return { changeId: "c-new" }; }),
  prepareUndo: vi.fn(async (args: unknown) => { void args; return { changeId: "c-undo" }; }),
  confirm: vi.fn(async (args: unknown) => { void args; return null; }),
  cancel: vi.fn(async (args: unknown) => { void args; return null; }),
}));
vi.mock("@/platform/navigation", () => {
  const router = { push: vi.fn(), replace: vi.fn(), latestLocation: () => ({ pathname: "/admin/ask-ai", search: "" }) };
  const params = new URLSearchParams();
  return { useRouter: () => router, useSearchParams: () => params, usePageSearchParams: () => params, usePathname: () => "/admin/ask-ai", usePagePathname: () => "/admin/ask-ai" };
});
vi.mock("convex/react", () => ({
  usePaginatedQuery: (...args: unknown[]) => {
    mocks.reads(...args);
    return { results: mocks.changes.map(mocks.convert), status: "Exhausted", loadMore: () => {} };
  },
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: { changeId?: string } | "skip") => {
    mocks.reads(reference, args);
    const name = getFunctionName(reference);
    if (name.endsWith(":get")) return args === "skip" || !args.changeId ? undefined : mocks.convert(mocks.byId[args.changeId] ?? null);
    if (name.endsWith(":openPastWindow")) return mocks.older.map(mocks.convert);
    // The chat (tests/unit/ask-ai-chat.test.ts) is off here: these tests cover the cards on their own.
    if (name.endsWith("staffAssistant:status")) return { chatEnabled: false };
    if (name.includes("staffAssistant:")) return undefined;
    return mocks.tasks;
  },
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => {
    mocks.writes(reference);
    const name = getFunctionName(reference).split(":")[1] as "prepare" | "prepareUndo" | "confirm" | "cancel";
    return mocks[name];
  },
}));

const NOW = Date.now();
const OWNER = { isOwner: true };
const task: AskAiTask = { kind: "resume_waiting_email", op: "run", impact: "normal", undo: "none", ownerOnly: true, typedField: null };
function change(over: Partial<AskAiChange> = {}): AskAiChange {
  return {
    id: "c1", kind: "resume_waiting_email", op: "run", impact: "normal", status: "pending",
    rows: [{ label: "waitingEmails", value: { type: "count", count: 37 } }],
    result: null, progress: null, progressAt: null, claimedAt: null,
    createdAt: NOW - 60_000, expiresAt: NOW + 9 * 60_000, resolvedAt: null, requesterName: "Narin", mine: true, source: "menu",
    undoOf: null, undoneBy: null, undoChain: { role: null, latest: null, inPlace: true }, undo: { kind: "reverse" }, undoable: false, undoRefusal: null, cancelReason: null,
    refusal: null, typed: null, args: null, ...over,
  };
}

mocks.convert = (change) => serverView(change as AskAiChange);

function access(role: "owner" | "manager"): StaffAccessView {
  const owner = role === "owner";
  return {
    email: null, role, companyScope: owner, branches: [], pendingInvitation: null, marketingInvitation: null, marketingRole: null,
    cashierRules: DEFAULT_CASHIER_RULES,
    capabilities: { checkout: true, approve: true, operations: true, manageTeam: owner, settings: owner, bookings: true, services: true, customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: owner },
  };
}

let root: Root;
const show = (role: "owner" | "manager" = "owner") => {
  const config = { locale: "en", timeZone: "Asia/Bangkok", messages: en } as Omit<ComponentProps<typeof IntlProvider>, "children">;
  return act(async () => root.render(createElement(IntlProvider, config as ComponentProps<typeof IntlProvider>, createElement(StaffAccessProvider, { access: access(role) }, createElement(AskAiView)))));
};
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (name: string | RegExp) => buttons().find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")));
const click = (name: string | RegExp) => act(async () => { expect(button(name), String(name)).toBeTruthy(); button(name)!.click(); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.changes = [];
  mocks.older = [];
  mocks.tasks = [task];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("the page", () => {
  it("is for owners: a manager sees why, with no Tasks menu and no calls", async () => {
    await show("manager");
    expect(text()).toContain("Ask AI is for owners");
    expect(button("Tasks")).toBeUndefined();
    expect(mocks.reads).not.toHaveBeenCalled();
    expect(mocks.writes).not.toHaveBeenCalled();
  });

  it("starts empty with a way into the Tasks menu, and no AI chat box", async () => {
    await show();
    expect(text()).toContain("What do you need done?");
    expect(document.querySelector("textarea")).toBeNull();
    await click("Open Tasks");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Resume waiting email");
  });

  it("lists only tasks it has a form for, with their op, undo and owner tags", async () => {
    mocks.tasks = [task, { ...task, kind: "some_future_task" }];
    await show();
    await click("Tasks");
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Resume waiting email");
    expect(dialog.textContent).not.toContain("some_future_task");
    expect(dialog.textContent).toContain("Run");
    expect(dialog.textContent).toContain("No undo needed");
    expect(dialog.textContent).toContain("Owner");
  });

  it("a task's form prepares a card through the server and the page asks for it by id only", async () => {
    await show();
    await click("Tasks");
    await click(/Resume waiting email/);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("restarts inbound emails");
    await click("Prepare card");
    expect(mocks.prepare).toHaveBeenCalledWith({ request: { kind: "resume_waiting_email", args: {} } });
  });

  it("shows this person's cards in time order, marked as from the Tasks menu, with Confirm and Cancel", async () => {
    mocks.changes = [change({ id: "c2", createdAt: NOW - 10_000 }), change({ id: "c1", createdAt: NOW - 50_000, status: "confirmed", resolvedAt: NOW - 40_000 })];
    await show();
    const cards = [...document.querySelectorAll<HTMLElement>("[data-change][role='group']")];
    expect(cards.map((card) => card.dataset.change)).toEqual(["c1", "c2"]);
    expect(text()).toContain("From the Tasks menu (no AI)");
    expect(button("Confirm")).toBeTruthy();
  });

  it("a refused Ask again shows exactly one alert, on its own card", async () => {
    mocks.changes = [change({ status: "stale", refusal: { reasonKey: "changed_since" } })];
    mocks.prepare.mockRejectedValueOnce(Object.assign(new Error("x"), { data: { code: "rate_limited" } }));
    await show();
    await click("Ask again");
    const alerts = [...document.querySelectorAll('[role="alert"]')];
    expect(alerts).toHaveLength(1);
    expect(alerts[0].closest("[data-change]")).toBeTruthy();
    expect(alerts[0].textContent).toContain("Too many cards just now");
  });

  it("Cancel with no reason sends only the change id", async () => {
    mocks.changes = [change()];
    await show();
    await click("Cancel");
    await click("Confirm cancel");
    expect(mocks.cancel).toHaveBeenCalledWith({ changeId: "c1" });
  });

  it("a refusal that arrives after the Tasks sheet was closed is shown on the page, not lost", async () => {
    let refuse!: (error: unknown) => void;
    mocks.prepare.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    await show();
    await click("Tasks");
    await click(/Resume waiting email/);
    await click("Prepare card");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => refuse(Object.assign(new Error("x"), { data: { code: "rate_limited" } })));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Too many cards just now");
    await click("Dismiss");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("Confirm asks the server by the change id alone", async () => {
    mocks.changes = [change()];
    await show();
    await click("Confirm");
    expect(mocks.confirm).toHaveBeenCalledWith({ changeId: "c1" });
  });

  it("Edit opens the form for that task and saving replaces the card", async () => {
    mocks.changes = [change()];
    await show();
    await click("Edit");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Edit · Resume waiting email");
    await click("Prepare card");
    expect(mocks.prepare).toHaveBeenCalledWith({ request: { kind: "resume_waiting_email", args: {} }, editOf: "c1" });
  });
});

describe("the clock", () => {
  const minutes = () => document.querySelector("[data-change] [class*='rounded-full'], [data-change]")?.textContent ?? "";
  /** In small steps, each flushed, so the clock's next timer is scheduled between them as it would be in a browser. */
  const advance = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) await act(async () => { vi.advanceTimersByTime(Math.min(100, left)); });
  };

  it("flips a card to Expired at the moment it expires, even when it loaded with 20 s left on a slow clock", async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      // The page is open with nothing on it, so its first timer is the slow 30 s one; the card arrives afterwards.
      await show();
      await advance(1_000);
      mocks.changes = [change({ expiresAt: start + 21_000 })];
      await show();
      expect(document.querySelector("[data-change]")?.getAttribute("data-state")).toBe("approval-requested");
      await advance(19_000);
      expect(document.querySelector("[data-change]")?.getAttribute("data-state")).toBe("approval-requested");
      await advance(1_200);
      expect(document.querySelector("[data-change]")?.getAttribute("data-state")).toBe("expired");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ticks every 5 s within two minutes of expiry, and once more at the expiry itself", async () => {
    vi.useFakeTimers();
    try {
      const start = Date.now();
      mocks.changes = [change({ expiresAt: start + 62_000 })];
      await show();
      expect(minutes()).toContain("Expires in 2 min");
      await advance(5_100);
      expect(minutes()).toContain("Expires in 1 min");
      mocks.changes = [change({ id: "c2", expiresAt: Date.now() + 7_000 })];
      await show();
      await advance(5_100);
      expect(document.querySelector("[data-change]")?.getAttribute("data-state")).toBe("approval-requested");
      await advance(2_000);
      expect(document.querySelector("[data-change]")?.getAttribute("data-state")).toBe("expired");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the server's change view", () => {
  it("maps onto the page's change: impact and typed value from the card, Undo from the shared rule", () => {
    const plain = change({ status: "confirmed", resolvedAt: NOW, undoable: true });
    expect(toAskAiChange(serverView(plain), OWNER, NOW)).toEqual({ ...plain, impact: "normal", threadId: null });
    const high = change({ typed: { fieldKey: "sku", expected: "RD-1182" }, undo: { kind: "until", until: NOW + 86_400_000 } });
    const mapped = toAskAiChange(serverView(high), OWNER, NOW);
    expect(mapped.impact).toBe("high");
    expect(mapped.typed).toEqual({ fieldKey: "sku", expected: "RD-1182" });
    expect(mapped.undo).toEqual(high.undo);
    // A value only the owner should know: the server's hideHint reaches the card, so its field shows no placeholder.
    const secret = change({ typed: { fieldKey: "approvalRef", expected: "RD-1182", hideHint: true } });
    expect(toAskAiChange(serverView(secret), OWNER, NOW).typed).toEqual({ fieldKey: "approvalRef", expected: "RD-1182", hideHint: true });
    // A page model refused for its 30 days, or for its own shorter time limit, reads the same way through the shared rule.
    for (const reasonKey of ["window_passed", "window_closed"]) {
      const refused = toAskAiChange(serverView(change({ status: "confirmed", resolvedAt: NOW, undoRefusal: { reasonKey } })), OWNER, NOW);
      expect(refused.undoable).toBe(false);
      expect(refused.undoRefusal).toEqual({ reasonKey });
    }
  });

  it("runs Undo's rule in the browser: the clock closes a time limit, and a non-owner may undo only their own", () => {
    const done = change({ status: "confirmed", resolvedAt: NOW, undoable: true, undo: { kind: "until", until: NOW + 60_000 } });
    expect(toAskAiChange(serverView(done), OWNER, NOW).undoable).toBe(true);
    const later = toAskAiChange(serverView(done), OWNER, NOW + 61_000);
    expect(later.undoable).toBe(false);
    expect(later.undoRefusal).toEqual({ reasonKey: "window_closed" });
    // Past the 30 days with no shorter limit of its own: the 30-day window's words.
    const old = change({ status: "confirmed", resolvedAt: NOW - 31 * 86_400_000, undoable: true });
    expect(toAskAiChange(serverView(old), OWNER, NOW).undoRefusal).toEqual({ reasonKey: "window_passed" });
    // A payload closed from the moment it ran (the redo of an Undo that archived): no undo at all.
    const final = toAskAiChange({ ...serverView(done), undo: { until: NOW } }, OWNER, NOW + 1);
    expect(final.undoRefusal).toEqual({ reasonKey: "irreversible" });
    const theirs = change({ status: "confirmed", resolvedAt: NOW, undoable: true, mine: false, requesterName: null });
    expect(toAskAiChange(serverView(theirs), OWNER, NOW).undoable).toBe(true);
    expect(toAskAiChange(serverView(theirs), { isOwner: false }, NOW).undoRefusal).toEqual({ reasonKey: "not_allowed" });
    expect(toAskAiChange(serverView(theirs), OWNER, NOW).requesterName).toBeNull();
  });
});

describe("Recent changes", () => {
  it("lists the last 30 days with status badges and an Undo that prepares the undo card", async () => {
    mocks.changes = [
      change({ id: "done", status: "confirmed", resolvedAt: NOW, undoable: true, createdAt: NOW - 3 * 86_400_000 }),
      change({ id: "old", status: "confirmed", resolvedAt: NOW, undo: { kind: "none" }, createdAt: NOW - 5 * 86_400_000 }),
    ];
    await show();
    const recent = document.querySelector('section[aria-labelledby="ask-ai-recent-title"]')!;
    expect(recent.textContent).toContain("Last 30 days");
    expect(recent.textContent).toContain("No undo");
    const undo = [...recent.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === "Undo Resume waiting email")!;
    await act(async () => undo.click());
    expect(mocks.prepareUndo).toHaveBeenCalledWith({ changeId: "done" });
  });

  it("keeps an older change whose undo is still open after the 30 days, with its Undo", async () => {
    mocks.changes = [change({ id: "done", status: "confirmed", resolvedAt: NOW, undoable: true, createdAt: NOW - 3 * 86_400_000 })];
    mocks.older = [change({
      id: "waiting", kind: "resume_waiting_email", status: "confirmed", createdAt: NOW - 45 * 86_400_000, resolvedAt: NOW - 45 * 86_400_000,
      undo: { kind: "until", until: NOW + 20 * 86_400_000 }, undoable: true,
    })];
    await show();
    const recent = document.querySelector('section[aria-labelledby="ask-ai-recent-title"]')!;
    const undos = [...recent.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.getAttribute("aria-label") === "Undo Resume waiting email");
    expect(undos).toHaveLength(2);
    // Listed after the 30-day rows (it is older than all of them).
    await act(async () => undos[1].click());
    expect(mocks.prepareUndo).toHaveBeenCalledWith({ changeId: "waiting" });
  });

  it("lists a change once when it is in both the 30-day list and the still-undoable list, newest first", async () => {
    const open = { status: "confirmed" as const, resolvedAt: NOW, undoable: true, undo: { kind: "until" as const, until: NOW + 40 * 86_400_000 } };
    mocks.changes = [change({ id: "new", ...open, createdAt: NOW - 86_400_000 }), change({ id: "both", ...open, createdAt: NOW - 29 * 86_400_000 })];
    mocks.older = [change({ id: "both", ...open, createdAt: NOW - 29 * 86_400_000 }), change({ id: "old", ...open, createdAt: NOW - 45 * 86_400_000 })];
    await show();
    const recent = document.querySelector('section[aria-labelledby="ask-ai-recent-title"]')!;
    const undos = [...recent.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.getAttribute("aria-label") === "Undo Resume waiting email");
    expect(undos).toHaveLength(3);
    for (const [index, id] of ["new", "both", "old"].entries()) {
      await act(async () => undos[index].click());
      expect(mocks.prepareUndo).toHaveBeenLastCalledWith({ changeId: id });
    }
  });

  it("badges: done, undone, no undo, and the undecided ones", () => {
    const status = (over: Partial<AskAiChange>) => recentStatus(change({ status: "confirmed", ...over }), NOW);
    expect([
      status({ undoable: true }), status({ undoneBy: "x" }), status({ undo: { kind: "none" } }),
      status({ undoRefusal: { reasonKey: "window_passed" } }), recentStatus(change({ status: "cancelled" }), NOW), recentStatus(change(), NOW),
      recentStatus(change({ status: "running", claimedAt: NOW - 20 * 60_000 }), NOW),
    ]).toEqual(["done", "undone", "noUndo", "noUndo", "cancelled", "waiting", "failed"]);
  });

  it("an undone change in the list opens its undo card by id", async () => {
    mocks.changes = [change({ id: "orig", status: "confirmed", resolvedAt: NOW, undoneBy: "u1", createdAt: NOW - 3 * 86_400_000 })];
    mocks.byId = { u1: change({ id: "u1", status: "confirmed", resolvedAt: NOW, undoOf: "orig", undo: { kind: "reverse" } }) };
    await show();
    const opener = button("Show the undo")!;
    opener.focus();
    await click("Show the undo");
    const opened = document.querySelector<HTMLElement>("[data-change='u1']")!;
    expect(opened.textContent).toContain("Undone · Resume waiting email");
    // The opened card takes focus; Back puts it on the button that opened it.
    expect(document.activeElement).toBe(opened);
    await click("Back");
    expect(document.querySelector("[data-change='u1']")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  describe("after a redo (A ← B undo ← C redo ← D undo of the redo)", () => {
    const at = { status: "confirmed" as const, resolvedAt: NOW, createdAt: NOW - 3 * 86_400_000, undo: { kind: "reverse" as const } };
    /** A put back by the redo C: done again, linking the redo, with no Undo of its own. */
    const putBack = change({ id: "A", ...at, undoneBy: "B", undoChain: { role: null, latest: { changeId: "C", role: "redo" }, inPlace: true } });
    const B = change({ id: "B", ...at, undoOf: "A", undoneBy: "C", undoChain: { role: "undo", latest: { changeId: "C", role: "redo" }, inPlace: false } });
    const C = change({ id: "C", ...at, undoOf: "B", undoable: true, undoChain: { role: "redo", latest: null, inPlace: true } });
    const row = (id: string) => document.querySelector<HTMLElement>(`section[aria-labelledby="ask-ai-recent-title"] li[data-change="${id}"]`)!;
    const rowButtons = (id: string) => [...row(id).querySelectorAll("button")].map((b) => b.textContent?.trim());

    it("badges: put back (success) when its effect is in place again, undone again after D", () => {
      expect(recentStatus(putBack, NOW)).toBe("putBack");
      expect(recentStatus(change({ ...putBack, undoChain: { role: null, latest: { changeId: "D", role: "undo" }, inPlace: false } }), NOW)).toBe("undone");
    });

    it("A reads Put back with Show the redo and no Undo; the redo opens and reads Redone, with Undo", async () => {
      mocks.changes = [putBack];
      mocks.byId = { C, B };
      await show();
      expect(row("A").textContent).toContain("Put back");
      expect(row("A").textContent).not.toContain("Undone");
      expect(rowButtons("A")).toEqual(["Show the redo"]);
      const badge = [...row("A").querySelectorAll("span")].find((el) => el.textContent?.trim() === "Put back")!;
      expect(badge.className).toMatch(/emerald|success|green/);
      await click("Show the redo");
      const opened = document.querySelector<HTMLElement>("[role='group'][data-change='C']")!;
      expect(opened.dataset.state).toBe("output-available");
      expect(opened.textContent).toContain("Redone · Resume waiting email");
      expect([...opened.querySelectorAll("button")].map((b) => b.textContent?.trim())).toContain("Undo");
      await click("Back");
      expect(document.activeElement).toBe(button("Show the redo"));
    });

    it("B, opened on its own, keeps Undone and links the redo; Show the redo moves on to C and Back returns to Recent changes", async () => {
      mocks.changes = [change({ ...putBack, undoChain: { ...putBack.undoChain, latest: { changeId: "B", role: "undo" }, inPlace: false } })];
      mocks.byId = { B, C };
      await show();
      const opener = button("Show the undo")!;
      opener.focus();
      await click("Show the undo");
      const opened = document.querySelector<HTMLElement>("[role='group'][data-change='B']")!;
      expect(opened.dataset.state).toBe("undone");
      expect(opened.textContent).toContain("Undone");
      await click("Show the redo");
      expect(document.querySelector("[role='group'][data-change='C']")).not.toBeNull();
      await click("Back");
      expect(document.activeElement).toBe(opener);
    });

    it("A undone again by D reads Undone, and Show the undo opens D, the newest link", async () => {
      mocks.changes = [change({ ...putBack, undoChain: { role: null, latest: { changeId: "D", role: "undo" }, inPlace: false } })];
      mocks.byId = { D: change({ id: "D", ...at, undoOf: "C", undoable: true, undoChain: { role: "undo", latest: null, inPlace: true } }) };
      await show();
      expect(row("A").textContent).toContain("Undone");
      expect(rowButtons("A")).toEqual(["Show the undo"]);
      await click("Show the undo");
      expect(document.querySelector<HTMLElement>("[role='group'][data-change='D']")?.textContent).toContain("Undone · Resume waiting email");
    });

    it("maps the server's chain onto the page's change", () => {
      expect(toAskAiChange(serverView(putBack), OWNER, NOW).undoChain).toEqual(putBack.undoChain);
    });
  });

  it("someone else's waiting card reads plain Waiting, not Waiting for you", async () => {
    expect(recentStatus(change({ mine: false }), NOW)).toBe("waitingOther");
    mocks.changes = [change({ id: "theirs", mine: false, requesterName: "Dao" }), change({ id: "mine" })];
    await show();
    const recent = document.querySelector('section[aria-labelledby="ask-ai-recent-title"]')!;
    expect(recent.textContent).toContain("by Dao");
    expect(recent.textContent).toContain("Waiting for you");
    expect(recent.querySelectorAll("li")).toHaveLength(2);
    expect([...recent.querySelectorAll("li")].find((li) => (li as HTMLElement).dataset.change === "theirs")?.textContent).not.toContain("Waiting for you");
  });

  it("leaves undo cards and replaced cards out of the list", () => {
    expect(listedChanges([change({ id: "a" }), change({ id: "b", undoOf: "a" }), change({ id: "c", status: "replaced" })]).map((c) => c.id)).toEqual(["a"]);
  });

  it("the column drops cards that expired or stalled, by the clock and not the stored status", () => {
    const day = 86_400_000;
    const cards = columnCards([
      change({ id: "live", createdAt: NOW - 2 * day, expiresAt: NOW + 60_000 }),
      change({ id: "dead", createdAt: NOW - 2 * day, expiresAt: NOW - 60_000 }),
      change({ id: "stalled", createdAt: NOW - 2 * day, status: "running", claimedAt: NOW - 20 * 60_000 }),
      change({ id: "working", createdAt: NOW - 2 * day, status: "running", claimedAt: NOW - 60_000 }),
      change({ id: "recent-dead", createdAt: NOW - 3_600_000, expiresAt: NOW - 60_000 }),
    ], NOW);
    expect(cards.map((c) => c.id)).toEqual(["live", "working", "recent-dead"]);
  });

  it("the column keeps open cards and the last day's, oldest first", () => {
    const day = 86_400_000;
    const cards = columnCards([
      change({ id: "new", createdAt: NOW - 1000 }),
      change({ id: "old-open", createdAt: NOW - 3 * day }),
      change({ id: "old-done", createdAt: NOW - 3 * day, status: "confirmed" }),
      change({ id: "mid", createdAt: NOW - 3_600_000, status: "confirmed" }),
    ], NOW);
    expect(cards.map((c) => c.id)).toEqual(["old-open", "mid", "new"]);
  });
});

describe("navigation", () => {
  const caps = (role: "owner" | "manager") => access(role).capabilities;
  it("Ask AI opens for owners only", () => {
    expect(adminPageAllowed("/admin/ask-ai", null, caps("owner"))).toBe(true);
    expect(adminPageAllowed("/admin/ask-ai", null, caps("manager"))).toBe(false);
  });

  it("is in an owner's sidebar, not a manager's, and never on the phone tab bar", () => {
    expect(adminNavFor(access("owner")).some((item) => item.href === "/admin/ask-ai")).toBe(true);
    expect(adminNavFor(access("manager")).some((item) => item.href === "/admin/ask-ai")).toBe(false);
    expect(ADMIN_TAB_BAR.some((item) => item.href === "/admin/ask-ai")).toBe(false);
    expect(ADMIN_NAV.find((item) => item.href === "/admin/ask-ai")?.keywords).toEqual(["assistant", "AI", "tasks", "undo"]);
  });
});
