// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";

const state = vi.hoisted(() => ({
  queue: undefined as unknown,
  card: undefined as unknown,
  calls: [] as [string, unknown][],
  writes: [] as [string, unknown][],
  fail: "" as string,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(ref);
    state.calls.push([name, args]);
    if (name === "pos/customerFollowUps:chaseQueue") return state.queue;
    if (name === "pos/customerFollowUps:customerChase") return state.card;
    return undefined;
  },
  useMutation: (ref: FunctionReference<"mutation">) => async (args: unknown) => {
    state.writes.push([getFunctionName(ref), args]);
    if (state.fail) throw new Error(state.fail);
    return { revision: 1 };
  },
}));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ replace: () => {}, push: () => {} }) }));
// The outcome-form tests render the form without a Radix dialog.
vi.mock("@/components/ui/dialog", async (original) => ({
  ...(await original<object>()),
  DialogHeader: ({ children }: { children: ReactNode }) => createElement("div", null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement("h2", null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement("p", null, children),
}));

import { ChaseQueue } from "@/components/admin/customers/ChaseQueue";
import { ChaseCard } from "@/components/admin/customers/ChaseCard";
import { OutcomeForm } from "@/components/admin/customers/ChaseActions";
import { dueText, nextAction, reasonText, type ChaseItem } from "@/components/admin/customers/customer-chase";

const customerId = "cust_1" as Id<"customers">;
const item = (extra: Partial<ChaseItem>): ChaseItem => ({
  key: "balance", kind: "balance", followUpId: null, reason: "Checkout balance", amount: 850000, date: null, count: 1, billId: "order_1" as Id<"orders">,
  due: "2026-11-30", dueState: "today", owner: null, mine: false, snoozedUntil: null, lastOutcome: null, revision: null, trigger: null, channels: null, until: null, ...extra,
}) as ChaseItem;
const row = (name: string, extra: Partial<ChaseItem>, more = 0) => ({ customerId: `cust_${name}` as Id<"customers">, name, contact: { kind: "phone" as const, last4: "4821" }, item: item(extra), more, updating: false });

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { queue: undefined, card: undefined, calls: [], writes: [], fail: "" });
  sessionStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
const links = () => [...document.querySelectorAll<HTMLAnchorElement>("a")].map((a) => [a.textContent, a.getAttribute("href")]);

describe("To chase queue", () => {
  it("shows each customer's reason, amount or date, due, owner and one next action, in the server's order", async () => {
    state.queue = {
      page: [
        row("Ben", { key: "f1", kind: "manual", followUpId: "f1" as Id<"followUps">, reason: "Call about the airport transfer", billId: null, amount: null, due: "2026-11-28", dueState: "overdue", owner: "Mali", revision: 2, lastOutcome: { kind: "no_answer", note: "Rang twice", at: 1, by: "Mali" } }),
        row("Nicha", {}, 1),
        row("Krit", { key: "expiring", kind: "expiring", reason: "Spa gift ends", amount: null, billId: null, date: "2026-12-05", due: "2026-12-05", dueState: "upcoming", mine: true, owner: "Mali" }),
      ],
      isDone: true, continueCursor: "",
    };
    await act(async () => root.render(createElement(ChaseQueue, { filter: "all" })));
    const rows = [...document.querySelectorAll("tbody tr")].map((tr) => tr.textContent);
    expect(rows[0]).toContain("Call about the airport transfer");
    expect(rows[0]).toContain("Overdue · ");
    expect(rows[0]).toContain("Last: No answer · Rang twice · Mali");
    expect(rows[1]).toContain("Checkout balance · ฿8,500");
    expect(rows[1]).toContain("+1 more item");
    expect(rows[1]).toContain("Unassigned");
    expect(rows[2]).toContain("Spa gift ends · last day");
    expect(rows[2]).toContain("You");
    // One next action each: open the bill, view the ledger, or log what happened.
    expect(links()).toContainEqual(["Open checkout", "/admin/checkout?order=order_1"]);
    expect(links()).toContainEqual(["View ledger", "/admin/customers/cust_Krit#packages"]);
    expect(button("Log outcome")).toBeDefined();
    expect(state.calls.find(([name]) => name === "pos/customerFollowUps:chaseQueue")?.[1]).toMatchObject({ filter: "all", paginationOpts: { numItems: 20, cursor: null } });
  });

  it("reopens the same filter and page, focused on the guest staff left from, for this staff member and date only", async () => {
    const queueArgs = () => state.calls.filter(([name]) => name === "pos/customerFollowUps:chaseQueue").map(([, args]) => args as { filter: string; today: string; paginationOpts: { cursor: string | null } });
    state.queue = { page: [row("Ben", {}), row("Nicha", {})], isDone: false, continueCursor: "page-2" };
    await act(async () => root.render(createElement(ChaseQueue, { filter: "balances" })));
    await act(async () => button("Next")!.click());
    expect(queueArgs().at(-1)?.paginationOpts.cursor).toBe("page-2");
    await act(async () => (document.querySelector('a[href="/admin/customers/cust_Nicha"]') as HTMLAnchorElement).click());
    const today = queueArgs().at(-1)!.today;
    expect(JSON.parse(sessionStorage.getItem("admin:customers:origin")!)).toMatchObject({ href: "/admin/customers?view=chase&filter=balances", label: "To chase · Balances", row: "cust_Nicha", index: 1, today });
    // Back (or the breadcrumb) mounts the queue afresh.
    const remount = async (filter: "balances" | "all" = "balances") => { await act(async () => root.unmount()); root = createRoot(document.body.appendChild(document.createElement("div"))); state.calls = []; await act(async () => root.render(createElement(ChaseQueue, { filter }))); };
    await remount();
    expect(queueArgs()[0].paginationOpts.cursor).toBe("page-2");
    expect(document.activeElement?.getAttribute("href")).toBe("/admin/customers/cust_Nicha");
    // Paid in the meantime: the guest now in its place takes focus; with none left, the list itself.
    await act(async () => (document.querySelector('a[href="/admin/customers/cust_Nicha"]') as HTMLAnchorElement).click());
    state.queue = { page: [row("Ben", {})], isDone: true, continueCursor: "" };
    await remount();
    expect(document.activeElement?.getAttribute("href")).toBe("/admin/customers/cust_Ben");
    await act(async () => (document.querySelector('a[href="/admin/customers/cust_Ben"]') as HTMLAnchorElement).click());
    state.queue = { page: [], isDone: true, continueCursor: "" };
    await remount();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("To chase: Balances");
    // Another filter starts at its own first page.
    await remount("all");
    expect(queueArgs()[0].paginationOpts.cursor).toBeNull();
    // A page kept from another business date isn't reused.
    sessionStorage.setItem("admin:customers:chase", JSON.stringify({ scope: `|2000-01-01|balances`, cursors: [null, "page-2"] }));
    await remount();
    expect(queueArgs()[0].paginationOpts.cursor).toBeNull();
  });

  it("shows the empty state for the selected reason", async () => {
    state.queue = { page: [], isDone: true, continueCursor: "" };
    await act(async () => root.render(createElement(ChaseQueue, { filter: "expiring" })));
    expect(document.body.textContent).toContain("No packages or vouchers end within 14 days.");
    expect(state.calls.find(([name]) => name === "pos/customerFollowUps:chaseQueue")?.[1]).toMatchObject({ filter: "expiring" });
  });

  it("shows loading rows before the first page arrives", async () => {
    await act(async () => root.render(createElement(ChaseQueue, { filter: "all" })));
    expect(document.body.textContent).toContain("Loading To chase");
  });
});

describe("outreach in To chase", () => {
  it("shows the reason, the channels the guest agreed to, Log outcome and Mark done", async () => {
    state.queue = {
      page: [
        row("Mia", { key: "review:stay_1", kind: "outreach", followUpId: null, reason: "Review request · Pool Villa 04", billId: null, amount: null, trigger: "review_request", channels: ["email", "line"], revision: null, until: "2026-12-12" }),
        row("Ben", { key: "occasion:birthday:2027", kind: "outreach", followUpId: "o2" as Id<"followUps">, reason: "Birthday · 5 Jan", billId: null, amount: null, trigger: "birthday", channels: [], revision: 0, until: "2027-01-05", lastOutcome: { kind: "sent", at: 1, by: "Mali", channel: "line" } }),
      ],
      isDone: true, continueCursor: "",
    };
    await act(async () => root.render(createElement(ChaseQueue, { filter: "outreach" })));
    const rows = [...document.querySelectorAll("tbody tr")].map((tr) => tr.textContent);
    expect(rows[0]).toContain("Review request · Pool Villa 04");
    expect(rows[0]).toContain("Agreed to: Email, LINE");
    expect(rows[1]).toContain("No channel agreed now. Record consent first.");
    expect(rows[1]).toContain("Last: Message sent · LINE · Mali");
    expect(document.querySelector('section[aria-label="To chase: Outreach"]')).toBeTruthy();
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="More actions: Review request · Pool Villa 04, Mia"]')!.click());
    const done = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Mark done");
    await act(async () => done!.click());
    // Addressed by what it is about; no task yet, so nothing expected.
    expect(state.writes.at(-1)).toEqual(["pos/customerFollowUps:updateChaseItem", { customerId: "cust_Mia", item: { kind: "outreach", key: "review:stay_1" }, expected: null, action: { type: "done" } }]);
  });

  it("caps a snooze at the item's last useful day and says so", async () => {
    // A fixed day before `until`; on or after it the form says the item can't be snoozed instead.
    vi.useFakeTimers({ now: new Date("2026-12-01T05:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    state.card = { items: [item({ key: "review:stay_1", kind: "outreach", followUpId: null, reason: "Review request · Pool Villa 04", billId: null, amount: null, trigger: "review_request", channels: ["email"], due: "2026-11-30", until: "2026-12-05" })], more: 0, moreCapped: false, updating: false, counted: true, partial: false };
    await act(async () => root.render(createElement(ChaseCard, { customerId, name: "Mia", canAdd: true, onSaved: () => {} })));
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label^="More actions"]')!.click());
    const snooze = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Snooze…");
    await act(async () => snooze!.click());
    expect(document.querySelector<HTMLInputElement>('input[type="date"]')?.max).toBe("2026-12-05");
    expect(document.body.textContent).toContain("Last useful day: ");
  });

  it("says what outreach shows when nothing is due", async () => {
    state.queue = { page: [], isDone: true, continueCursor: "" };
    await act(async () => root.render(createElement(ChaseQueue, { filter: "outreach" })));
    expect(document.body.textContent).toContain("No outreach due.");
  });
});

describe("profile To chase card", () => {
  it("lists what is due with its actions, and says Updating before the first count", async () => {
    await act(async () => root.render(createElement(ChaseCard, { customerId, name: "Nicha", canAdd: true, onSaved: () => {} })));
    expect(document.body.textContent).toContain("Loading To chase");
    state.card = null;
    await act(async () => root.render(createElement(ChaseCard, { customerId, name: "Nicha", canAdd: true, onSaved: () => {} })));
    expect(document.body.textContent).toContain("Updating…");
    state.card = { items: [item({}), item({ key: "f1", kind: "manual", followUpId: "f1" as Id<"followUps">, reason: "Send the villa photos", billId: null, amount: null, dueState: "upcoming", due: "2026-12-02", revision: 0 }), item({ kind: "expiring", key: "expiry" })], more: 0, moreCapped: false, updating: false, counted: true, partial: true };
    await act(async () => root.render(createElement(ChaseCard, { customerId, name: "Nicha", canAdd: true, onSaved: () => {} })));
    const items = [...document.querySelectorAll('ul[aria-label="To chase for Nicha"] > li')].map((li) => li.textContent);
    expect(items[0]).toContain("Checkout balance · ฿8,500");
    expect(items[1]).toContain("Send the villa photos");
    expect(links()).toContainEqual(["Open checkout", "/admin/checkout?order=order_1"]);
    expect(links()).toContainEqual(["View ledger", "#packages"]);
    expect(button("Add follow-up")).toBeDefined();
    expect(document.body.textContent).toContain("something may be missing");
    state.card = { items: [], more: 0, moreCapped: false, updating: false, counted: true, partial: false };
    await act(async () => root.render(createElement(ChaseCard, { customerId, name: "Nicha", canAdd: false, onSaved: () => {} })));
    expect(document.body.textContent).toContain("Nothing to chase.");
    expect(button("Add follow-up")).toBeUndefined();
  });

  it("sends the state the screen showed when logging an outcome, and keeps the dialog open with the server's refusal", async () => {
    state.card = { items: [item({ key: "f1", kind: "manual", followUpId: "f1" as Id<"followUps">, reason: "Send the villa photos", billId: null, amount: null, revision: 3 })], more: 0, moreCapped: false, updating: false, counted: true, partial: false };
    const saved: string[] = [];
    await act(async () => root.render(createElement(ChaseCard, { customerId, name: "Nicha", canAdd: true, onSaved: (message: string) => saved.push(message) })));
    await act(async () => button("Log outcome")!.click());
    const radio = (label: string) => [...document.querySelectorAll<HTMLLabelElement>("label")].find((l) => l.textContent?.trim() === label)!.querySelector("input")!;
    await act(async () => radio("Left a message").click());
    state.fail = "Someone changed this. Review it again.";
    await act(async () => button("Save outcome")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Someone changed this. Review it again.");
    expect(state.writes.at(-1)).toEqual(["pos/customerFollowUps:updateChaseItem", { customerId, item: { kind: "manual", followUpId: "f1" }, expected: { taskId: "f1", revision: 3 }, action: { type: "outcome", outcome: "left_message" } }]);
    state.fail = "";
    await act(async () => button("Save outcome")!.click());
    expect(saved).toEqual(["Outcome saved."]);
  });
});

describe("item dialogs", () => {
  const manual = (revision: number) => item({ key: "f1", kind: "manual", followUpId: "f1" as Id<"followUps">, reason: "Send the villa photos", billId: null, amount: null, revision });
  const render = () => act(async () => root.render(createElement(ChaseCard, { customerId, name: "Nicha", canAdd: true, onSaved: () => {} })));

  it("submits the revision the dialog opened on, even after the item changed underneath it, so the server can refuse it", async () => {
    state.card = { items: [manual(3)], more: 0, moreCapped: false, updating: false, counted: true, partial: false };
    await render();
    await act(async () => button("Log outcome")!.click());
    // Someone else logs an outcome while this dialog is open: the item now shows revision 4.
    state.card = { items: [manual(4)], more: 0, moreCapped: false, updating: false, counted: true, partial: false };
    await render();
    const reached = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((input) => input.value === "reached")!;
    await act(async () => reached.click());
    await act(async () => button("Save outcome")!.click());
    expect(state.writes.at(-1)?.[1]).toMatchObject({ item: { kind: "manual", followUpId: "f1" }, expected: { taskId: "f1", revision: 3 } });
  });

  it("says a snooze moves the due date, and lists how many follow-ups are not shown", async () => {
    state.card = { items: [manual(0)], more: 12, moreCapped: false, updating: false, counted: true, partial: false };
    await render();
    expect(document.body.textContent).toContain("12 more follow-ups due later.");
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label^="More actions"]')!.click());
    const snooze = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Snooze…");
    expect(snooze).toBeDefined();
    await act(async () => snooze!.click());
    expect(document.body.textContent).toContain("Moves the due date for Nicha to the day you choose. It stays in To chase under Upcoming until then.");
    expect(button("Move due date")).toBeDefined();
  });
});

describe("outcome dialog", () => {
  function Harness({ onSave, outreach }: { onSave: (outcome: string, note: string, channel: string | null) => void; outreach?: ChaseItem["channels"] }) {
    const shown = outreach === undefined ? { reason: "Checkout balance", kind: "balance" as const, channels: null } : { reason: "Review request · Pool Villa 04", kind: "outreach" as const, channels: outreach };
    return createElement(OutcomeForm, { item: shown, name: "Nicha", pending: false, error: "", onCancel: () => {}, onSave });
  }
  it("needs an outcome, and a note for Other, before it saves", async () => {
    const saves: [string, string][] = [];
    await act(async () => root.render(createElement(Harness, { onSave: (outcome, note) => saves.push([outcome, note]) })));
    await act(async () => button("Save outcome")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Choose what happened.");
    const other = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((input) => input.value === "other")!;
    await act(async () => other.click());
    await act(async () => button("Save outcome")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Add a note saying what happened.");
    const note = document.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "  Asked to call back Monday  ");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save outcome")!.click());
    expect(saves).toEqual([["other", "Asked to call back Monday"]]);
    // Six outcomes, each a 44px target.
    expect([...document.querySelectorAll('input[type="radio"]')].map((input) => (input as HTMLInputElement).value)).toEqual(["reached", "no_answer", "left_message", "paid", "not_interested", "other"]);
    expect(document.querySelector('label.min-h-11')).not.toBeNull();
  });

  it("asks outreach for the channel used, from the channels the guest agreed to only, and offers Message sent instead of Paid", async () => {
    const saves: [string, string, string | null][] = [];
    await act(async () => root.render(createElement(Harness, { outreach: ["email", "line"], onSave: (outcome, note, channel) => saves.push([outcome, note, channel]) })));
    const values = (name: string) => [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].map((input) => input.value);
    expect(values("channel")).toEqual(["email", "line"]);
    expect(values("outcome")).toEqual(["sent", "reached", "no_answer", "left_message", "not_interested", "other"]);
    const pick = (name: string, value: string) => act(async () => document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!.click());
    await pick("outcome", "sent");
    await act(async () => button("Save outcome")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Choose the channel you used.");
    await pick("channel", "line");
    await act(async () => button("Save outcome")!.click());
    expect(saves).toEqual([["sent", "", "line"]]);
  });

  it("tells staff to record consent first when the guest agreed to no channel now", async () => {
    await act(async () => root.render(createElement(Harness, { outreach: [], onSave: () => {} })));
    expect(document.body.textContent).toContain("hasn't agreed to marketing on any channel now");
    await act(async () => button("Save outcome")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("This guest hasn't agreed to any channel. Record their consent first.");
  });

  it("words due dates and reasons plainly", () => {
    expect(dueText({ due: "2026-11-30", dueState: "today" })).toBe("Today");
    expect(dueText({ due: "2026-11-28", dueState: "overdue" })).toMatch(/^Overdue · /);
    expect(reasonText({ kind: "balance", reason: "Checkout balance", amount: 850000, date: null, count: 2 })).toBe("Checkout balance · ฿8,500 across 2 bills");
    // A stay on no bill is named, and opens where it is paid from.
    expect(reasonText({ kind: "balance", reason: "Stay at Pool Villa", amount: 2940000, date: null, count: 1 })).toBe("Stay at Pool Villa · ฿29,400");
    expect(reasonText({ kind: "balance", reason: "Stay at Pool Villa", amount: 2940000, date: null, count: 3 })).toBe("Stay at Pool Villa · ฿29,400, with 2 more unpaid");
    expect(nextAction({ kind: "balance", billId: null }, "/admin/customers/c1")).toEqual({ label: "See unpaid", href: "/admin/customers/c1#unpaid" });
  });
});
