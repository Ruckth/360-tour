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
    undoOf: null, undoneBy: null, undoChain: { role: null, latest: null, inPlace: true }, undo: { kind: "none" }, undoable: false, undoRefusal: null,
    cancelReason: null, refusal: null, typed: null, args: null,
    ...over,
  };
}
/** A task with an Undo, so the Undo rules can be seen. */
const reversible = (over: Partial<AskAiChange> = {}) => change({ undo: { kind: "reverse" }, ...over });
const high = (over: Partial<AskAiChange> = {}) => change({ impact: "high", undo: { kind: "until", until: Date.UTC(2027, 0, 31) }, typed: { fieldKey: "waitingEmails", expected: "RD-1182" }, ...over });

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
    expect(text()).toContain("MaintenanceNot running");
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

  it("warns before confirming a large SKU repair and shows no Undo afterwards", async () => {
    const sku = change({ kind: "clear_duplicate_sku", op: "update", rows: [] });
    await card({ change: sku, ...calls() });
    expect(text()).toContain("Too many variants share this SKU. This change cannot be undone.");
    await card({ change: { ...sku, status: "confirmed", resolvedAt: AT }, ...calls() });
    expect(text()).toContain("This change cannot be undone.");
    expect(button("Undo")).toBeUndefined();
  });

  it("undo-pending: an undo card says so and confirms the undo, with no Edit", async () => {
    await card({ change: reversible({ undoOf: "c0" }), ...calls() });
    expect(text()).toContain("Undo · Resume waiting email");
    expect(labels()).toEqual(["Cancel", "Confirm undo"]);
    expect(text()).toContain("The undo is also recorded and can be undone");
  });

  it("undo-pending: a one-way undo makes no promise that it can be undone, before or while it runs", async () => {
    const oneWay = change({ kind: "request_stock", undoOf: "c0", undo: { kind: "none" } });
    await card({ change: oneWay, ...calls() });
    expect(labels()).toEqual(["Cancel", "Confirm undo"]);
    expect(text()).not.toContain("can be undone");
    expect(text()).not.toContain("No undo needed");
    await card({ change: { ...oneWay, status: "running", claimedAt: NOW - 1000 } });
    expect(group().dataset.state).toBe("running");
    expect(text()).not.toContain("can be undone");
    expect(text()).not.toContain("No undo needed");
  });

  it("undone: the original is marked undone and loses its Undo", async () => {
    await card({ change: reversible({ status: "confirmed", resolvedAt: AT, undoneBy: "c2", undoable: false }), onUndo: async () => {} });
    expect(group().dataset.state).toBe("undone");
    expect(text()).toContain("Undone. Nothing else to do.");
    expect(button("Undo")).toBeUndefined();
  });

  it("undone: a result that no longer holds is gone (an undone coupon is not Live); done and put back still show it", async () => {
    const done = { status: "confirmed" as const, resolvedAt: AT, result: [{ label: "couponStatus", value: { type: "choice" as const, choice: "active" } }] };
    await card({ change: reversible(done) });
    expect(text()).toContain("Coupon statusLive");
    await card({ change: reversible({ ...done, undoneBy: "c2" }) });
    expect(group().dataset.state).toBe("undone");
    expect(text()).not.toContain("Coupon status");
    await card({ change: reversible({ ...done, undoneBy: "c2", undoChain: { role: null, latest: { changeId: "c3", role: "redo" }, inPlace: true } }) });
    expect(group().dataset.state).toBe("put-back");
    expect(text()).toContain("Coupon statusLive");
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

  it("another owner's waiting card says who it waits for, with no buttons", async () => {
    await card({ change: change({ mine: false, requesterName: "Nok" }), ...calls() });
    expect(text()).toContain("Waiting for Nok to confirm");
    expect(buttons()).toHaveLength(0);
    await card({ change: change({ mine: false, requesterName: null }), ...calls() });
    expect(text()).toContain("Waiting for another owner to confirm");
  });

  it("a card that expires under the person's focus moves focus to the message that says so", async () => {
    await card({ change: change(), ...calls() });
    const confirm = button("Confirm")!;
    await act(async () => confirm.focus());
    expect(document.activeElement).toBe(confirm);
    // The clock passes the card's time: the buttons go away, and focus must not fall to the page.
    await card({ change: change({ expiresAt: NOW - 1000 }), ...calls() });
    expect(group().dataset.state).toBe("expired");
    expect(document.activeElement?.getAttribute("role")).toBe("status");
    expect(document.activeElement?.textContent).toContain("expired");
  });

  it("a card that expires while focus is elsewhere leaves focus alone", async () => {
    await card({ change: change(), ...calls() });
    const outside = document.body.appendChild(document.createElement("button"));
    await act(async () => outside.focus());
    await card({ change: change({ expiresAt: NOW - 1000 }), ...calls() });
    expect(document.activeElement).toBe(outside);
  });

  it("stale: says what changed and offers Ask again", async () => {
    await card({ change: change({ status: "stale", refusal: { reasonKey: "changed_since" } }), ...calls() });
    expect(text()).toContain("This changed after the card was made. Nothing was run.");
    // One message: the banner already says it, so the reason adds no second line.
    expect(text()).not.toContain("Check it by hand");
    expect(labels()).toEqual(["Ask again"]);
    await card({ change: change({ status: "stale", refusal: { reasonKey: "inbound_off" } }), ...calls() });
    expect(text()).toContain("Inbound email is switched off.");
  });

  it("failed before it started: an alert with the reason and the footer says nothing ran", async () => {
    await card({ change: change(), ...calls() });
    await card({ change: change({ status: "failed", resolvedAt: NOW - 5000, refusal: { reasonKey: "inbound_off" } }), ...calls() });
    expect(group().dataset.state).toBe("output-error");
    // It happened while the card was on screen, so it is announced.
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Something went wrong. Nothing was run.");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Inbound email is switched off");
    expect(text()).toContain("Waiting emails37");
    expect(buttons()).toHaveLength(0);
    expect(text()).toContain("Nothing was run");
  });

  it("failed before the page opened, even seconds before: not announced on load", async () => {
    await card({ change: change({ status: "failed", resolvedAt: NOW - 20_000 }) });
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(text()).toContain("Something went wrong. Nothing was run.");
  });

  it("failed after it started: says part of it may have run, names no reason, and says what to do next", async () => {
    await card({ change: change({ status: "failed", claimedAt: NOW - 600_000, resolvedAt: AT, refusal: { reasonKey: "inbound_off" }, progress: [{ label: "resumedEmails", value: { type: "count", count: 50 } }] }) });
    expect(text()).toContain("Part of it may have run");
    expect(text()).not.toContain("Inbound email is switched off");
    expect(text()).toContain("Emails resumed50");
    expect(text()).toContain("Check Recent changes before trying again.");
    expect(text()).not.toContain("Nothing was run");
    // An unknown code on a card that started never reads as "nothing was changed".
    await card({ change: change({ status: "failed", claimedAt: NOW - 600_000, resolvedAt: AT, refusal: { reasonKey: "brand_new" } }) });
    expect(text()).not.toContain("Nothing was changed");
    expect(text()).not.toContain("Try again");
  });

  it("every code the engine stores or throws has its own words, not the generic line", async () => {
    for (const code of ["stalled", "progress_lost", "digest_mismatch", "not_found", "irreversible", "not_allowed", "not_done", "unknown_task", "not_offered_to_ai", "invalid_reason", "not_asker", "not_authenticated", "typed_mismatch", "not_pending", "invalid_args", "rate_limited", "window_passed", "window_closed", "already_undone", "changed_since", "inbound_off", "maintenance_on", "not_authorized", "typed_not_given", "undo_chain_too_long", "cost_start_too_far"]) {
      expect(en.Commerce.assistant.reasons[code as keyof typeof en.Commerce.assistant.reasons], code).toBeTruthy();
    }
    await card({ change: change({ status: "failed", refusal: { reasonKey: "digest_mismatch" } }) });
    expect(text()).toContain("The card no longer matches what was prepared.");
  });

  it("a part-run failure always has a next step in its footer, never an empty strip", async () => {
    await card({ change: change({ status: "failed", claimedAt: NOW - 600_000, resolvedAt: AT }) });
    const footer = [...document.querySelectorAll("div")].find((el) => el.className.includes("bg-muted/40"));
    expect(footer?.textContent).toContain("Check Recent changes");
  });

  it("an undo card that finished never shows an undo-refusal banner or the generic line", async () => {
    await card({ change: reversible({ undoOf: "c0", status: "confirmed", resolvedAt: AT, undoable: false, undoRefusal: { reasonKey: "window_passed" } }), onUndo: async () => {} });
    expect(group().dataset.state).toBe("output-available");
    expect(text()).not.toContain("Nothing was changed");
    expect(text()).not.toContain("30-day");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Confirmed 14:03 by you");
  });

  it("a finished undo card's action is a Redo, with a line saying what it does", async () => {
    await card({ change: reversible({ undoOf: "c0", status: "confirmed", resolvedAt: AT, undoable: true }), onUndo: async () => {} });
    expect(labels()).toEqual(["Redo"]);
    expect(text()).toContain("Puts the change back while nothing has changed since");
    await card({ change: reversible({ status: "confirmed", resolvedAt: AT, undoable: true }), onUndo: async () => {} });
    expect(labels()).toEqual(["Undo"]);
  });

  it("another owner's finished card offers Undo but never Confirm or Cancel", async () => {
    await card({ change: reversible({ mine: false, requesterName: "Dao", status: "confirmed", resolvedAt: AT, undoable: true }), onUndo: async () => {} });
    expect(labels()).toEqual(["Undo"]);
    expect(text()).toContain("Confirmed 14:03 by Dao");
  });

  it("the countdown never shows more than the card's ten minutes", async () => {
    await card({ change: change({ expiresAt: NOW + 11 * 60_000 }) });
    expect(text()).toContain("Expires in 10 min");
  });

  it("working shows once, and its undo line is the task's own", async () => {
    const running = { status: "running" as const, claimedAt: NOW - 60_000, progressAt: NOW - 30_000 };
    await card({ change: change(running) });
    expect(text().match(/Working…/g)).toHaveLength(1);
    expect(text()).toContain("It keeps going if you leave this page.");
    expect(text()).toContain("No undo needed");
    await card({ change: reversible(running) });
    expect(text()).toContain("Undo is available when it finishes");
    expect(text()).not.toContain("Can be undone");
  });

  it("a task with no undo says so in its own words: the mail task's, else 'Cannot be undone'", async () => {
    await card({ change: change() });
    expect(text()).toContain("No undo needed");
    await card({ change: change({ kind: "some_other_task" }) });
    expect(text()).toContain("Cannot be undone");
    expect(text()).not.toContain("No undo needed");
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
    expect(text()).toContain("This changed after the change was made. Check it by hand before trying again.");
    expect(button("Undo")).toBeUndefined();
  });

  it("maps each database status to the AI SDK state names", () => {
    const state = (status: AskAiChange["status"], over: Partial<AskAiChange> = {}) => cardStateOf(change({ status, ...over }), NOW);
    expect([state("pending"), state("running", { claimedAt: NOW - 1000 }), state("confirmed"), state("confirmed", { undoneBy: "x" }), state("cancelled"), state("failed"), state("expired"), state("replaced"), state("stale")]).toEqual([
      "approval-requested", "running", "output-available", "undone", "output-denied", "output-error", "expired", "replaced", "stale",
    ]);
  });
});

describe("after a redo (A ← B undo ← C redo ← D undo of the redo)", () => {
  const ran = { status: "confirmed" as const, resolvedAt: AT, result: [{ label: "resumedEmails", value: { type: "count" as const, count: 37 } }] };
  /** A, put back by the redo C. */
  const putBack = (over: Partial<AskAiChange> = {}) =>
    reversible({ ...ran, undoneBy: "B", undoChain: { role: null, latest: { changeId: "C", role: "redo" }, inPlace: true }, ...over });

  it("A reads as done again: not finished or dashed, the put-back line and receipt, no Undo, and a link to the redo", async () => {
    const onOpen = vi.fn();
    await card({ change: putBack(), onUndo: async () => {}, onOpen });
    expect(group().dataset.state).toBe("put-back");
    expect(group().className).not.toContain("border-dashed");
    expect(group().className).toContain("border-emerald-200");
    expect(text()).toContain("Put back");
    expect(text()).toContain("Undone, then put back by a redo");
    expect(text()).not.toContain("Nothing else to do");
    expect(text()).toContain("Emails resumed37");
    expect(document.querySelector('p[role="status"]')?.textContent).toBe("Confirmed 14:03 by you");
    expect(labels()).toEqual(["Show the redo"]);
    await click("Show the redo");
    expect(onOpen).toHaveBeenCalledWith("C", button("Show the redo"));
  });

  it("without a way to open changes, A shows no link (and still no Undo)", async () => {
    await card({ change: putBack(), onUndo: async () => {} });
    expect(labels()).toEqual([]);
    expect(text()).toContain("Undone, then put back by a redo");
  });

  it("B, the undo a redo reversed, keeps Undone and links the redo", async () => {
    const onOpen = vi.fn();
    await card({ change: reversible({ ...ran, undoOf: "A", undoneBy: "C", undoChain: { role: "undo", latest: { changeId: "C", role: "redo" }, inPlace: false } }), onUndo: async () => {}, onOpen });
    expect(group().dataset.state).toBe("undone");
    expect(group().className).toContain("border-dashed");
    expect(text()).toContain("Undone");
    expect(labels()).toEqual(["Show the redo"]);
  });

  it("C, the redo, is worded as a redo: Confirm redo, then Redone with an Undo", async () => {
    const redo = { undoOf: "B", undoChain: { role: "redo" as const, latest: null, inPlace: true } };
    await card({ change: reversible(redo), ...calls() });
    expect(text()).toContain("Redo · Resume waiting email");
    expect(labels()).toEqual(["Cancel", "Confirm redo"]);
    expect(text()).toContain("The redo is also recorded and can be undone");
    await card({ change: reversible({ ...redo, ...ran, undoable: true }), onUndo: async () => {} });
    expect(text()).toContain("Redone · Resume waiting email");
    expect(labels()).toEqual(["Undo"]);
    expect(text()).toContain("Undo works while nobody else has changed this");
  });

  it("A undone again by D reads Undone and links D as the undo; B, put back by D, says an undo put it back", async () => {
    const onOpen = vi.fn();
    await card({ change: putBack({ undoChain: { role: null, latest: { changeId: "D", role: "undo" }, inPlace: false } }), onUndo: async () => {}, onOpen });
    expect(group().dataset.state).toBe("undone");
    expect(text()).toContain("Undone. Nothing else to do.");
    await click("Show the undo");
    expect(onOpen).toHaveBeenCalledWith("D", expect.any(HTMLElement));
    await card({ change: reversible({ ...ran, undoOf: "A", undoneBy: "C", undoChain: { role: "undo", latest: { changeId: "D", role: "undo" }, inPlace: true } }), onOpen });
    expect(group().dataset.state).toBe("put-back");
    expect(text()).toContain("Undone, then put back by an undo");
    expect(labels()).toEqual(["Show the undo"]);
  });

  it("B, put back by D, is titled as an undo that ran (Undone), not as one waiting to run", async () => {
    const b = (undoChain: AskAiChange["undoChain"]) => reversible({ ...ran, undoOf: "A", undoneBy: "C", undoChain });
    await card({ change: b({ role: "undo", latest: { changeId: "D", role: "undo" }, inPlace: true }), onOpen: () => {} });
    expect(group().dataset.state).toBe("put-back");
    expect(document.querySelector("h3")?.textContent).toBe("Undone · Resume waiting email");
    expect(document.querySelector("h3")?.textContent).not.toMatch(/^Undo ·/);
    expect(text()).toContain("Put back");
    // The redo C, put back by a later undo of D, is likewise Redone.
    await card({ change: reversible({ ...ran, undoOf: "B", undoneBy: "D", undoChain: { role: "redo", latest: { changeId: "E", role: "redo" }, inPlace: true } }), onOpen: () => {} });
    expect(document.querySelector("h3")?.textContent).toBe("Redone · Resume waiting email");
    // Before D, B is undone: it keeps the plain Undo title with the Undone badge.
    await card({ change: b({ role: "undo", latest: { changeId: "C", role: "redo" }, inPlace: false }), onOpen: () => {} });
    expect(document.querySelector("h3")?.textContent).toBe("Undo · Resume waiting email");
  });

  it("a chain too long to read whole (no newest link named) reads Undone and links the direct undo", async () => {
    const onOpen = vi.fn();
    await card({ change: putBack({ undoChain: { role: null, latest: null, inPlace: false } }), onUndo: async () => {}, onOpen });
    expect(group().dataset.state).toBe("undone");
    expect(text()).not.toContain("put back");
    await click("Show the undo");
    expect(onOpen).toHaveBeenCalledWith("B", expect.any(HTMLElement));
  });

  it("words the put-back card in Thai", async () => {
    await card({ change: putBack(), onOpen: () => {} }, th, "th");
    expect(text()).toContain("นำกลับมาแล้ว");
    expect(text()).toContain("ย้อนกลับแล้ว จากนั้นนำกลับมาด้วยการทำซ้ำ");
    expect(labels()).toEqual(["ดูการทำซ้ำ"]);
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

  it("names the last whole day when the deadline is resort midnight, and keeps the time otherwise", async () => {
    // Resort midnight on 1 Jan 2027 (17:00 UTC the day before): open through 31 Dec.
    await card({ change: done({ undo: { kind: "until", until: Date.UTC(2026, 11, 31, 17) } }), onUndo: async () => {} });
    expect(text()).toContain("Undo until 31 Dec 2026");
    expect(text()).not.toContain("00:00");
    await card({ change: done({ undo: { kind: "until", until: Date.UTC(2026, 11, 31, 17) } }), onUndo: async () => {} }, th, "th");
    expect(text()).toContain("ย้อนกลับได้ถึง 31 ธ.ค. 2569");
    await card({ change: done({ undo: { kind: "until", until: Date.UTC(2026, 11, 31, 18, 30) } }), onUndo: async () => {} });
    expect(text()).toContain("Undo until 1 Jan 2027, 01:30");
  });

  it("a refused Undo leaves the card as it was and names the reason", async () => {
    const onUndo = vi.fn(async () => { throw Object.assign(new Error("x"), { data: { code: "changed_since" } }); });
    await card({ change: done({}), onUndo });
    await click("Undo");
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(text()).toContain("This changed after the change was made");
    expect(button("Undo")).toBeTruthy();
  });
});

describe("typed confirmation", () => {
  it("keeps Confirm off until the typed value matches", async () => {
    const handlers = calls();
    await card({ change: high(), ...handlers });
    expect(text()).toContain("High impact");
    const input = document.querySelector<HTMLInputElement>('input[placeholder="RD-1182"]')!;
    expect(document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("Type to confirm: Waiting emails");
    expect(button("Confirm")!.disabled).toBe(true);
    await type(input, "RD-118");
    expect(button("Confirm")!.disabled).toBe(true);
    await type(input, " RD-1182 ");
    expect(button("Confirm")!.disabled).toBe(false);
    expect(text()).toContain("Matches. Confirm is on.");
    await click("Confirm");
    expect(handlers.onConfirm).toHaveBeenCalledWith("RD-1182");
  });

  it("compares the way the server does: inner runs of spaces, full-width letters and Thai", async () => {
    const attempt = async (expected: string, entered: string) => {
      await card({ change: high({ typed: { fieldKey: "waitingEmails", expected } }), ...calls() });
      await type(document.querySelector<HTMLInputElement>("input")!, entered);
      return !button("Confirm")!.disabled;
    };
    expect(await attempt("RD 1182", "  RD    1182 ")).toBe(true);
    expect(await attempt("RD-1182", "ＲＤ－１１８２")).toBe(true);
    expect(await attempt("ผ้าเช็ดตัว ขนาดใหญ่", "ผ้าเช็ดตัว   ขนาดใหญ่")).toBe(true);
    expect(await attempt("RD-1182", "rd-1182")).toBe(false);
    expect(await attempt("ผ้าเช็ดตัว", "ผ้าเช็ดตัวx")).toBe(false);
  });

  it("gives no hint when only the owner should know the value, and still gates Confirm", async () => {
    await card({ change: high({ typed: { fieldKey: "approvalRef", expected: "RD-1182", hideHint: true } }), ...calls() });
    const input = document.querySelector<HTMLInputElement>("input")!;
    expect(input.placeholder).toBe("");
    expect(text()).not.toContain("RD-1182");
    expect(button("Confirm")!.disabled).toBe(true);
    await type(input, "RD-1182");
    expect(button("Confirm")!.disabled).toBe(false);
  });

  it("a redo of a high-impact change asks for the value too", async () => {
    const handlers = calls();
    await card({ change: high({ undoOf: "c0", undoChain: { role: "redo", latest: null, inPlace: true }, undo: { kind: "reverse" } }), ...handlers });
    const input = document.querySelector<HTMLInputElement>('input[placeholder="RD-1182"]')!;
    expect(input).toBeTruthy();
    expect(button("Confirm redo")!.disabled).toBe(true);
    await type(input, "RD-1182");
    await click("Confirm redo");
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

  it("Keep card returns focus to the Cancel button that opened the box", async () => {
    await card({ change: change(), ...calls() });
    await click("Cancel");
    await click("Keep card");
    expect(document.activeElement).toBe(button("Cancel"));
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
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Inbound email is switched off.");
    expect(buttons().every((b) => !b.disabled)).toBe(true);
    onConfirm.mockResolvedValueOnce(undefined);
    await click("Confirm");
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("after a successful Confirm the buttons stay locked until the card changes, and free themselves after 10 s if it never does", async () => {
    vi.useFakeTimers();
    try {
      const onConfirm = vi.fn(async () => {});
      await card({ change: change(), ...calls(), onConfirm });
      await click("Confirm");
      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(buttons().every((b) => b.disabled)).toBe(true);
      await act(async () => { vi.advanceTimersByTime(9_000); });
      expect(buttons().every((b) => b.disabled)).toBe(true);
      await act(async () => { vi.advanceTimersByTime(1_500); });
      expect(buttons().every((b) => !b.disabled)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a card that goes away takes its release timer with it", async () => {
    vi.useFakeTimers();
    try {
      await card({ change: change(), ...calls(), onConfirm: async () => {} });
      await click("Confirm");
      expect(vi.getTimerCount()).toBe(1);
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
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

  it("a long task that answers Confirm with running takes focus once, and does not steal it again when it finishes", async () => {
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Confirm");
    await card({ change: change({ status: "running", claimedAt: NOW - 1000 }), ...handlers });
    const line = document.querySelector<HTMLElement>('p[role="status"]')!;
    expect(line.textContent).toBe("It keeps going if you leave this page.");
    expect(document.activeElement).toBe(line);
    (document.body.appendChild(document.createElement("button"))).focus();
    const elsewhere = document.activeElement;
    await card({ change: change({ status: "confirmed", resolvedAt: AT, claimedAt: NOW - 1000 }), ...handlers });
    expect(document.activeElement).toBe(elsewhere);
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

  it("a late answer never takes focus from a field the person is typing in", async () => {
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    const onFocused = vi.fn();
    await card({ change: change(), autoFocus: true, onFocused });
    expect(document.activeElement).toBe(field);
    expect(onFocused).toHaveBeenCalledTimes(1);
    // The same for the receipt after Confirm.
    const handlers = calls();
    await card({ change: change(), ...handlers });
    await click("Confirm");
    field.focus();
    await card({ change: change({ status: "confirmed", resolvedAt: AT }), ...handlers });
    expect(document.activeElement).toBe(field);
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
    expect(text()).toContain("ปิดปรับปรุงระบบไม่ได้ปิดปรับปรุง");
    expect(text()).toContain("หมดอายุใน 7 นาที");
    expect(labels()).toEqual(["แก้ไข", "ยกเลิก", "ยืนยัน"]);
  });

  it("words the receipt and the nothing-ran footer in Thai", async () => {
    await card({ change: change({ status: "confirmed", resolvedAt: AT }) }, th, "th");
    expect(document.querySelector('p[role="status"]')?.textContent).toBe("ยืนยันเมื่อ 14:03 โดย คุณ");
    await card({ change: change({ status: "replaced" }) }, th, "th");
    expect(text()).toContain("มีการ์ดใหม่มาแทน จึงยังไม่ได้ทำอะไร");
    expect(text()).toContain("ยังไม่ได้ทำอะไร");
  });

  it("an unknown task or reason from a newer server reads generically instead of as a key", async () => {
    await card({ change: change({ kind: "some_new_task", rows: [] }) });
    await card({ change: change({ kind: "some_new_task", status: "failed", resolvedAt: NOW - 1000, refusal: { reasonKey: "brand_new" }, rows: [{ label: "someNewRow", value: { type: "text", text: "x" } }] }) });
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
    // A row can word its own on and off.
    expect(formatCardValue({ type: "state", on: false }, f, "maintenance")).toBe("Not running");
    expect(formatCardValue({ type: "state", on: true }, f, "maintenance")).toBe("Running");
    expect(formatCardValue({ type: "state", on: false }, th_format, "maintenance")).toBe("ไม่ได้ปิดปรับปรุง");
    expect(formatCardValue({ type: "state", on: true }, f, "inboundEmail")).toBe("On");
    expect(formatInstant(Date.UTC(2027, 0, 31, 17, 0), f)).toBe("1 Feb 2027, 00:00");
  });

  it("names a moment by its clock today and by its day otherwise, always in resort time", () => {
    const f = format("en");
    expect(formatWhen(AT, f, NOW)).toBe("14:03");
    expect(formatWhen(Date.UTC(2026, 11, 18, 2, 10), f, NOW)).toBe("Yesterday 09:10");
    expect(formatWhen(Date.UTC(2026, 11, 18, 2, 10), format("th"), NOW)).toBe("เมื่อวาน 09:10");
    expect(formatWhen(Date.UTC(2026, 11, 12, 9, 40), f, NOW)).toBe("12 Dec, 16:40");
  });
});
