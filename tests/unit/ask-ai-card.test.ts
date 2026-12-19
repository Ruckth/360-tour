// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskAiChange } from "@/components/admin/ask-ai/ask-ai-types";
import { cardStateOf } from "@/components/admin/ask-ai/card-state";
import { ChangeCard, type ChangeCardProps } from "@/components/admin/ask-ai/ChangeCard";
import { formatCardValue, formatInstant, formatWhen } from "@/lib/ask-ai/card-format";
import en from "../../messages/commerce/en.json";
import th from "../../messages/commerce/th.json";

/* Ask AI cards · every state, the typed confirmation, Undo's visibility, Thai, Cancel's reason box and the receipt focus. */

const NOW = Date.UTC(2026, 11, 19, 7, 5);
const AT = Date.UTC(2026, 11, 19, 7, 3);
let root: Root;

function change(over: Partial<AskAiChange> = {}): AskAiChange {
  return {
    id: "c1", kind: "resume_waiting_email", op: "run", impact: "normal", status: "pending",
    rows: [
      { label: "waitingEmails", value: { type: "count", count: 37 } },
      { label: "inboundEmail", value: { type: "state", on: true } },
      { label: "maintenance", value: { type: "state", on: false } },
    ],
    result: null, progress: null, progressAt: null, claimedAt: null,
    createdAt: AT, expiresAt: NOW + 7 * 60_000, resolvedAt: null, requesterName: "Narin", mine: true, source: "menu",
    undoOf: null, undoneBy: null, undo: { kind: "none" }, undoable: false, undoRefusal: null,
    cancelReason: null, refusal: null, typed: null, args: null,
    ...over,
  };
}
/** A task with an Undo, so the Undo rules can be seen. */
const reversible = (over: Partial<AskAiChange> = {}) => change({ undo: { kind: "reverse" }, ...over });
const high = (over: Partial<AskAiChange> = {}) => change({ impact: "high", undo: { kind: "until", until: Date.UTC(2027, 0, 31) }, typed: { fieldKey: "default", expected: "RD-1182" }, ...over });

const calls = () => ({ onConfirm: vi.fn(async (typed: string) => void typed), onCancel: vi.fn(async (reason: string) => void reason), onUndo: vi.fn(async () => {}), onEdit: vi.fn(), onAskAgain: vi.fn(async () => {}) });

function card(props: Partial<ChangeCardProps> & { change: AskAiChange }, messages: unknown = en, locale = "en") {
  const config = { locale, timeZone: "Asia/Bangkok", messages } as Omit<ComponentProps<typeof IntlProvider>, "children">;
  const node = createElement(IntlProvider, config as ComponentProps<typeof IntlProvider>, createElement(ChangeCard, { now: NOW, onConfirm: async () => {}, onCancel: async () => {}, ...props }));
  return act(async () => root.render(node));
}
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (name: string) => buttons().find((b) => b.textContent?.trim() === name);
const labels = () => buttons().map((b) => b.textContent?.trim());
const click = (name: string) => act(async () => { expect(button(name), name).toBeTruthy(); button(name)!.click(); });
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const group = () => document.querySelector<HTMLElement>('[role="group"]')!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("card states", () => {
  it("names the card by its title and describes it by its rows", async () => {
    await card({ change: change() });
    const el = group();
    expect(document.getElementById(el.getAttribute("aria-labelledby")!)?.textContent).toBe("Resume waiting email");
    expect(document.getElementById(el.getAttribute("aria-describedby")!)?.textContent).toContain("Waiting emails37");
    expect(el.dataset.state).toBe("approval-requested");
  });

  it("approval-requested: rows, expiry, and Edit / Cancel / Confirm", async () => {
    await card({ change: change(), ...calls() });
    expect(text()).toContain("Expires in 7 min");
    expect(text()).toContain("Inbox · Run · Runs as you (Owner)");
    expect(text()).toContain("Inbound emailOn");
    expect(text()).toContain("MaintenanceOff");
    expect(labels()).toEqual(["Edit", "Cancel", "Confirm"]);
    expect(text()).toContain("No undo needed");
  });

  it("running: working badge, no buttons, what the batches have done so far", async () => {
    await card({ change: change({ status: "running", claimedAt: NOW - 60_000, progressAt: NOW - 30_000, progress: [{ label: "resumedEmails", value: { type: "count", count: 13 } }] }) });
    expect(group().dataset.state).toBe("running");
    expect(text()).toContain("Working…");
    expect(text()).toContain("Emails resumed13");
    expect(buttons()).toHaveLength(0);
    expect(group().getAttribute("aria-busy")).toBe("true");
  });

  it("output-available: receipt, done badge, and the no-undo reason for an irreversible task", async () => {
    await card({ change: change({ status: "confirmed", resolvedAt: AT, result: [{ label: "resumedEmails", value: { type: "count", count: 37 } }] }) });
    expect(group().dataset.state).toBe("output-available");
    expect(text()).toContain("Done");
    expect(text()).toContain("Emails resumed37");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Confirmed 14:03 by you");
    expect(text()).toContain("No undo needed: this only restarts waiting emails.");
    expect(button("Undo")).toBeUndefined();
  });

  it("undo-pending: an undo card says so and confirms the undo, with no Edit", async () => {
    await card({ change: reversible({ undoOf: "c0" }), ...calls() });
    expect(text()).toContain("Undo · Resume waiting email");
    expect(labels()).toEqual(["Cancel", "Confirm undo"]);
    expect(text()).toContain("The undo is also recorded and can be undone");
  });

  it("undone: the original is marked undone and loses its Undo", async () => {
    await card({ change: reversible({ status: "confirmed", resolvedAt: AT, undoneBy: "c2", undoable: false }), onUndo: async () => {} });
    expect(group().dataset.state).toBe("undone");
    expect(text()).toContain("Undone. Nothing else to do.");
    expect(button("Undo")).toBeUndefined();
  });

  it("output-denied: the cancel reason shows and the footer says nothing ran", async () => {
    await card({ change: change({ status: "cancelled", resolvedAt: AT, cancelReason: "wrong variant" }) });
    expect(group().dataset.state).toBe("output-denied");
    expect(text()).toContain("Reason: wrong variant");
    expect(text()).toContain("Nothing was run");
    expect(document.querySelector('p[role="status"]')?.textContent).toBe("Cancelled 14:03 by you");
    expect(text()).not.toContain("Can be undone");
  });

  it("expired: by status, and by the clock for a pending card past its time", async () => {
    await card({ change: change({ status: "expired" }), ...calls() });
    expect(text()).toContain("This card expired at 14:12. Nothing was run.");
    expect(labels()).toEqual(["Ask again"]);
    await card({ change: change({ expiresAt: NOW - 1000 }), ...calls() });
    expect(group().dataset.state).toBe("expired");
    expect(text()).toContain("Nothing was run");
  });

  it("stale: says what changed and offers Ask again", async () => {
    await card({ change: change({ status: "stale", refusal: { reasonKey: "changed_since" } }), ...calls() });
    expect(text()).toContain("This changed after the card was made. Nothing was run.");
    expect(text()).toContain("Someone changed this after the card was made");
    expect(labels()).toEqual(["Ask again"]);
  });

  it("failed before it started: an alert with the reason and the footer says nothing ran", async () => {
    await card({ change: change({ status: "failed", resolvedAt: AT, refusal: { reasonKey: "inbound_off" } }), ...calls() });
    expect(group().dataset.state).toBe("output-error");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Something went wrong. Nothing was run.");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Inbound email is switched off");
    expect(text()).toContain("Waiting emails37");
    expect(buttons()).toHaveLength(0);
    expect(text()).toContain("Nothing was run");
  });

  it("failed after it started: says part of it may have run, with what it did so far", async () => {
    await card({ change: change({ status: "failed", claimedAt: NOW - 600_000, resolvedAt: AT, refusal: { reasonKey: "maintenance_on" }, progress: [{ label: "resumedEmails", value: { type: "count", count: 50 } }] }) });
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Part of it may have run");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Maintenance is on");
    expect(text()).toContain("Emails resumed50");
    expect(text()).not.toContain("Nothing was run");
  });

  it("a running change with no news for 15 minutes reads as failed", async () => {
    await card({ change: change({ status: "running", claimedAt: NOW - 16 * 60_000, progressAt: NOW - 15 * 60_000 }) });
    expect(group().dataset.state).toBe("output-error");
    expect(text()).toContain("Part of it may have run");
  });

  it("a card whose asker has no name reads \"another owner\"", async () => {
    await card({ change: change({ mine: false, requesterName: null }) });
    expect(text()).toContain("Runs as another owner (Owner)");
  });

  it("someone else's card shows its rows and who asked, with nothing for this person to press", async () => {
    await card({ change: change({ mine: false, requesterName: "Dao" }), ...calls() });
    expect(text()).toContain("Runs as Dao (Owner)");
    expect(buttons()).toHaveLength(0);
  });

  it("replaced: a newer card took over", async () => {
    await card({ change: change({ status: "replaced" }) });
    expect(text()).toContain("Replaced by a newer card. Nothing was run.");
    expect(buttons()).toHaveLength(0);
  });

  it("undo-refused: a done card says why Undo can't run and where to fix it", async () => {
    await card({ change: reversible({ status: "confirmed", resolvedAt: AT, undoable: false, undoRefusal: { reasonKey: "changed_since" } }), onUndo: async () => {} });
    expect(text()).toContain("Someone changed this after the card was made. Open the record to fix it by hand.");
    expect(button("Undo")).toBeUndefined();
  });

  it("maps each database status to the AI SDK state names", () => {
    const state = (status: AskAiChange["status"], over: Partial<AskAiChange> = {}) => cardStateOf(change({ status, ...over }), NOW);
    expect([state("pending"), state("running", { claimedAt: NOW - 1000 }), state("confirmed"), state("confirmed", { undoneBy: "x" }), state("cancelled"), state("failed"), state("expired"), state("replaced"), state("stale")]).toEqual([
      "approval-requested", "running", "output-available", "undone", "output-denied", "output-error", "expired", "replaced", "stale",
    ]);
  });
});

describe("Undo visibility", () => {
  const done = (over: Partial<AskAiChange>) => reversible({ status: "confirmed", resolvedAt: AT, undoable: true, ...over });

  it("shows Undo only on a confirmed, undoable change the viewer can undo", async () => {
    await card({ change: done({}), onUndo: async () => {} });
    expect(labels()).toEqual(["Undo"]);
    expect(text()).toContain("Undo works while nobody else has changed this");
  });

  it("hides it when the server says no, when already undone, when the task has none, and without a handler", async () => {
    await card({ change: done({ undoable: false }), onUndo: async () => {} });
    expect(button("Undo")).toBeUndefined();
    await card({ change: done({ undoneBy: "x" }), onUndo: async () => {} });
    expect(button("Undo")).toBeUndefined();
    await card({ change: done({ undo: { kind: "none" }, undoable: false, undoRefusal: { reasonKey: "irreversible" } }), onUndo: async () => {} });
    expect(button("Undo")).toBeUndefined();
    await card({ change: done({}) });
    expect(button("Undo")).toBeUndefined();
  });

  it("never shows it before the change ran", async () => {
    await card({ change: reversible({ undoable: true }), onUndo: async () => {} });
    expect(button("Undo")).toBeUndefined();
  });

  it("says until when an undo has a deadline", async () => {
    await card({ change: done({ undo: { kind: "until", until: Date.UTC(2027, 0, 31) } }), onUndo: async () => {} });
    expect(text()).toContain("Undo until 31 Jan 2027");
  });

  it("a refused Undo leaves the card as it was and names the reason", async () => {
    const onUndo = vi.fn(async () => { throw Object.assign(new Error("x"), { data: { code: "changed_since" } }); });
    await card({ change: done({}), onUndo });
    await click("Undo");
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Someone changed this after the card was made");
    expect(button("Undo")).toBeTruthy();
  });
});

describe("typed confirmation", () => {
  it("keeps Confirm off until the typed value matches", async () => {
    const handlers = calls();
    await card({ change: high(), ...handlers });
    expect(text()).toContain("High impact");
    const input = document.querySelector<HTMLInputElement>('input[placeholder="RD-1182"]')!;
    expect(document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("Type the value shown on the card to confirm");
    expect(button("Confirm")!.disabled).toBe(true);
    await type(input, "RD-118");
    expect(button("Confirm")!.disabled).toBe(true);
    await type(input, " RD-1182 ");
    expect(button("Confirm")!.disabled).toBe(false);
    expect(text()).toContain("Matches. Confirm is on.");
    await click("Confirm");
    expect(handlers.onConfirm).toHaveBeenCalledWith("RD-1182");
  });

  it("an ordinary card needs no typing", async () => {
    await card({ change: change() });
    expect(document.querySelector("input")).toBeNull();
    expect(button("Confirm")!.disabled).toBe(false);
  });
});

describe("Cancel's reason", () => {
  it("opens an optional reason box, Keep card backs out, Confirm cancel sends the reason", async () => {
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Cancel");
    const input = document.querySelector<HTMLInputElement>("input")!;
    expect(document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("Reason (optional)");
    expect(document.activeElement).toBe(input);
    expect(labels()).toEqual(["Keep card", "Confirm cancel"]);
    await click("Keep card");
    expect(document.querySelector("input")).toBeNull();
    expect(labels()).toEqual(["Edit", "Cancel", "Confirm"]);
    await click("Cancel");
    await type(document.querySelector<HTMLInputElement>("input")!, "wrong variant");
    await click("Confirm cancel");
    expect(handlers.onCancel).toHaveBeenCalledWith("wrong variant");
  });

  it("works with no reason at all", async () => {
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Cancel");
    await click("Confirm cancel");
    expect(handlers.onCancel).toHaveBeenCalledWith("");
  });
});

describe("calls in flight", () => {
  it("disables every button while Confirm is out, and a failed call leaves the card retryable with the reason", async () => {
    let fail!: (error: unknown) => void;
    const onConfirm = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    await card({ change: change(), ...calls(), onConfirm });
    await click("Confirm");
    expect(buttons().every((b) => b.disabled)).toBe(true);
    await click("Confirm");
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await act(async () => fail(Object.assign(new Error("x"), { data: { code: "inbound_off" } })));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Inbound email is switched off, so there is nothing to resume.");
    expect(buttons().every((b) => !b.disabled)).toBe(true);
    onConfirm.mockResolvedValueOnce(undefined);
    await click("Confirm");
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("an unexplained failure says to retry, in words", async () => {
    await card({ change: change(), ...calls(), onConfirm: async () => { throw new Error("[CONVEX] Server Error"); } });
    await click("Confirm");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Could not do that. Check your connection and try again.");
  });

  it("Edit and Ask again hand control to the page", async () => {
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Edit");
    expect(handlers.onEdit).toHaveBeenCalledTimes(1);
    await card({ change: change({ status: "stale" }), ...handlers });
    await click("Ask again");
    expect(handlers.onAskAgain).toHaveBeenCalledTimes(1);
  });
});

describe("receipt focus", () => {
  it("after the decision, the buttons give way to a focused status receipt", async () => {
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Confirm");
    await card({ change: change({ status: "confirmed", resolvedAt: AT }), ...handlers });
    const receipt = document.querySelector<HTMLElement>('p[role="status"]')!;
    expect(receipt.textContent).toBe("Confirmed 14:03 by you");
    expect(document.activeElement).toBe(receipt);
    expect(button("Confirm")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
  });

  it("a cancel moves focus to the cancelled receipt", async () => {
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Cancel");
    await click("Confirm cancel");
    await card({ change: change({ status: "cancelled", resolvedAt: AT }), ...handlers });
    expect(document.activeElement?.textContent).toBe("Cancelled 14:03 by you");
  });

  it("a server refusal after Confirm moves focus to the message that says nothing ran", async () => {
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Confirm");
    await card({ change: change({ status: "stale" }), ...handlers });
    expect(document.activeElement?.textContent).toContain("This changed after the card was made");
  });

  it("does not steal focus when the status changes without this person acting", async () => {
    await card({ change: change(), ...calls() });
    const before = document.activeElement;
    await card({ change: change({ status: "confirmed", resolvedAt: AT }), ...calls() });
    expect(document.activeElement).toBe(before);
  });

  it("autoFocus puts focus on a new card once", async () => {
    const onFocused = vi.fn();
    await card({ change: change(), autoFocus: true, onFocused });
    expect(document.activeElement).toBe(group());
    expect(onFocused).toHaveBeenCalledTimes(1);
  });
});

describe("Thai", () => {
  it("words the card, its rows and its buttons in Thai", async () => {
    await card({ change: change(), ...calls() }, th, "th");
    expect(document.getElementById(group().getAttribute("aria-labelledby")!)?.textContent).toBe("ดึงอีเมลที่รอค้างต่อ");
    expect(text()).toContain("กล่องข้อความ · สั่งทำงาน · ทำในนามคุณ (เจ้าของ)");
    expect(text()).toContain("อีเมลที่รออยู่37");
    expect(text()).toContain("อีเมลขาเข้าเปิด");
    expect(text()).toContain("การบำรุงรักษาปิด");
    expect(text()).toContain("หมดอายุใน 7 นาที");
    expect(labels()).toEqual(["แก้ไข", "ยกเลิก", "ยืนยัน"]);
  });

  it("words the receipt and the nothing-ran footer in Thai", async () => {
    await card({ change: change({ status: "confirmed", resolvedAt: AT }) }, th, "th");
    expect(document.querySelector('p[role="status"]')?.textContent).toBe("ยืนยันเมื่อ 14:03 โดยคุณ");
    await card({ change: change({ status: "replaced" }) }, th, "th");
    expect(text()).toContain("มีการ์ดใหม่มาแทน จึงยังไม่ได้ทำอะไร");
    expect(text()).toContain("ยังไม่ได้ทำอะไร");
  });

  it("an unknown task or reason from a newer server reads generically instead of as a key", async () => {
    await card({ change: change({ kind: "some_new_task", status: "failed", refusal: { reasonKey: "brand_new" }, rows: [{ label: "someNewRow", value: { type: "text", text: "x" } }] }) });
    expect(text()).toContain("Task");
    expect(text()).toContain("Detail");
    expect(text()).not.toContain("some_new_task");
    expect(text()).not.toContain("someNewRow");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Nothing was changed. Try again.");
  });
});

describe("card values", () => {
  const format = (locale: string) => ({
    locale,
    t: (key: string, values?: Record<string, string | number>) => {
      const message = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], (locale === "th" ? th : en).Commerce.assistant) as string;
      return message.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ""));
    },
    has: (key: string) => key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], (locale === "th" ? th : en).Commerce.assistant) !== undefined,
  });

  it("formats typed values with the shared helpers, in resort time and satang", () => {
    const f = format("en");
    const th_format = format("th");
    expect(formatCardValue({ type: "text", text: "RD-1" }, f)).toBe("RD-1");
    expect(formatCardValue({ type: "sku", sku: "CO-250" }, f)).toBe("CO-250");
    expect(formatCardValue({ type: "sku", sku: null }, f)).toBe("none");
    expect(formatCardValue({ type: "method", method: "average" }, f)).toBe("Weighted average");
    expect(formatCardValue({ type: "date", date: "2027-02-01" }, f)).toBe("1 Feb 2027");
    expect(formatCardValue({ type: "money", satang: 259450 }, f)).toBe("฿2,594.50");
    expect(formatCardValue({ type: "count", count: 37 }, f)).toBe("37");
    expect(formatCardValue({ type: "count", count: 500, atLeast: true }, f)).toBe("500+");
    expect(formatCardValue({ type: "state", on: true }, f)).toBe("On");
    expect(formatCardValue({ type: "state", on: false }, th_format), "th").toBe("ปิด");
    expect(formatInstant(Date.UTC(2027, 0, 31, 17, 0), f)).toBe("1 Feb 2027, 00:00");
  });

  it("names a moment by its clock today and by its day otherwise, always in resort time", () => {
    expect(formatWhen(AT, { locale: "en" }, NOW)).toBe("14:03");
    expect(formatWhen(Date.UTC(2026, 11, 12, 9, 40), { locale: "en" }, NOW)).toBe("12 Dec, 16:40");
  });
});
