// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Doc, Id } from "convex/_generated/dataModel";
import { LIVE_POLICY_ERROR, mergeSiteSettings } from "convex/shared/siteSettings";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigurationHistoryRecords, RecordHistoryPanel } from "@/components/admin/RecordHistoryPanel";
import { AdminSettingsView } from "@/components/admin/AdminSettingsView";

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  aiModels: undefined as unknown,
  tab: "",
  history: [] as unknown[],
  records: [] as unknown[],
  status: "Exhausted",
  loadMore: vi.fn(),
  update: vi.fn(),
  restore: vi.fn(),
  pageCalls: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => state.confirm }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => (getFunctionName(ref) === "settings/settings:get" ? state.settings : getFunctionName(ref) === "settings/settings:aiModels" ? state.aiModels : undefined),
  useMutation: (ref: FunctionReference<"mutation">) => (getFunctionName(ref) === "settings/settings:restore" ? state.restore : state.update),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) => {
    state.pageCalls(getFunctionName(ref), args);
    return { results: getFunctionName(ref) === "settings/configurationHistory:records" ? state.records : state.history, status: state.status, loadMore: state.loadMore };
  },
}));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePageSearchParams: () => new URLSearchParams(state.tab ? `tab=${state.tab}` : "") }));
vi.mock("@/components/admin/SetupChecklist", () => ({ SetupChecklistCard: () => null }));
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
  }) => createElement("input", { id, name, value, disabled, onChange: (event: { target: { value: string } }) => onValueChange(event.target.value) }),
}));
const event: Doc<"recordChanges"> = {
  _id: "history1" as Id<"recordChanges">,
  _creationTime: 0,
  entityType: "settings",
  entityId: "default",
  recordedAt: Date.parse("2026-11-01T03:00:00Z"),
  effectiveAt: Date.parse("2026-10-31T17:00:00Z"),
  actor: "admin@example.com",
  kind: "updated",
  before: { businessName: "Earlier name", accessToken: "never-show-this" },
  after: { businessName: "Current name", accessToken: "never-show-this-either" },
};
let root: Root;
const render = (node: ReactNode) => act(async () => root.render(node));
const button = (text: string) => [...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === text)!;
const click = (text: string) => act(async () => button(text).click());
const RESTORE = "Restore settings to before this";
/** Settings history is one closed History section; open it. */
const openHistory = () =>
  act(async () => {
    const details = [...document.querySelectorAll("details")].find((node) => node.querySelector("summary")?.textContent?.startsWith("History"))!;
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
const input = () => document.querySelector<HTMLInputElement>("#settings-business-businessName")!;
const change = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.settings = { ...mergeSiteSettings(null), revision: 4, updatedAt: event.recordedAt };
  state.aiModels = { providers: [], fastReplies: true, guest: { model: "gpt-6-luna", provider: "OpenAI", problem: null }, planning: null, staff: { model: "gpt-6-luna", provider: "OpenAI", problem: null } };
  state.tab = "";
  state.history = [event];
  state.records = [];
  state.status = "Exhausted";
  state.loadMore.mockReset();
  state.update.mockReset().mockResolvedValue(null);
  state.restore.mockReset();
  state.pageCalls.mockReset();
  state.confirm.mockReset().mockResolvedValue(true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("renders readable selected changes, actor/effective time and cursor pagination, excluding unknown secret fields", async () => {
  state.status = "CanLoadMore";
  await render(createElement(RecordHistoryPanel, { entityType: "settings", entityId: "default" }));
  expect(document.body.textContent).toContain("Business name");
  expect(document.body.textContent).toContain("Earlier name");
  expect(document.body.textContent).toContain("Current name");
  expect(document.body.textContent).toContain("Admin · Recorded");
  expect(document.body.textContent).toContain("Bangkok");
  expect(document.body.textContent).toContain("History begins");
  expect(document.body.textContent).not.toContain("accessToken");
  expect(document.body.textContent).not.toContain("never-show");
  await click("Load older changes");
  expect(state.loadMore).toHaveBeenCalledWith(10);
});
it("renders deleted time off as readable dates and allows discovering its history without a current record", async () => {
  const start = Date.parse("2026-10-31T02:00:00Z");
  state.history = [{ ...event, entityType: "timeOff", entityId: "removed-off", kind: "removed",
    before: { staffId: "staff1", label: "Sick leave", start, end: start + 3600000 }, after: null }];
  await render(createElement(RecordHistoryPanel, { entityType: "timeOff", title: "All staff time off history" }));
  expect(state.pageCalls).toHaveBeenCalledWith("settings/recordHistory:list", { entityType: "timeOff", entityId: undefined });
  expect(document.body.textContent).toContain("Removed");
  expect(document.body.textContent).toContain("Sick leave");
  expect(document.body.textContent).toMatch(/31 Oct( 2026)?, 09:00 \(Bangkok\)/);
  expect(document.body.textContent).not.toContain(String(start));
});
it("disables applying history while a draft is dirty and retains that draft after a failed save", async () => {
  state.update.mockRejectedValue(new Error("Settings changed. Review the latest configuration and try again."));
  await render(createElement(AdminSettingsView));
  expect(button("Save")).toBeUndefined();
  await openHistory();
  await change("Unsaved draft");
  expect(button("Save").disabled).toBe(false);
  expect(button(RESTORE).disabled).toBe(true);
  await click("Save");
  expect(state.update).toHaveBeenCalledWith(
    expect.objectContaining({ expectedRevision: 4, business: expect.objectContaining({ businessName: "Unsaved draft" }) }),
  );
  expect(input().value).toBe("Unsaved draft");
  expect(document.body.textContent).toContain("Settings changed");
  expect(button(RESTORE).disabled).toBe(true);
});
it("saves built-in defaults without requiring an edit, using the live revision", async () => {
  state.settings = { ...mergeSiteSettings(null), revision: 4 };
  await render(createElement(AdminSettingsView));
  expect(document.body.textContent).toContain("Using built-in defaults");
  expect(button("Discard")).toBeUndefined();
  expect(button("Save")).toBeUndefined();
  expect(button("Save defaults").disabled).toBe(false);
  await click("Save defaults");
  expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 4, business: expect.objectContaining({ businessName: mergeSiteSettings(null).businessName }) }));
  expect(button("Save")).toBeUndefined();
  expect(button("Save defaults")).toBeUndefined();
});
it("applies history with the live revision, prevents duplicate pending writes and reports a rejected restore", async () => {
  let reject!: (error: Error) => void;
  state.restore.mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  await render(createElement(AdminSettingsView));
  expect(document.body.textContent).not.toContain(RESTORE);
  await openHistory();
  await click(RESTORE);
  // The confirm says the whole snapshot comes back, not just this tab.
  expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Restore settings to before this change?", description: expect.stringContaining("every settings tab") }));
  expect(state.restore).toHaveBeenCalledWith({ historyId: event._id, expectedRevision: 4, side: "before" });
  expect(button(RESTORE).disabled).toBe(true);
  expect(button("Save")).toBeUndefined();
  expect(input().disabled).toBe(true);
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.update).not.toHaveBeenCalled();
  await act(async () => reject(new Error("Settings changed. Review and try again.")));
  expect(document.body.textContent).toContain("Settings changed");
  expect(input().disabled).toBe(false);
  expect(state.restore).toHaveBeenCalledTimes(1);
});
it("refreshes the edited fields from a successful restoration without overwriting excluded instructions", async () => {
  state.restore.mockResolvedValue({
    ...mergeSiteSettings(null),
    businessName: "Restored name",
    ai: { tone: "Calm", maxWords: 80, extraInstructions: "retained on server" },
    revision: 5,
  });
  await render(createElement(AdminSettingsView));
  await openHistory();
  await click(RESTORE);
  expect(input().value).toBe("Restored name");
  expect(document.body.textContent).toContain("Saved");
  expect(button(RESTORE).disabled).toBe(false);
  expect(button("Save")).toBeUndefined();
});
it("says when restoring also changes the guest website switches (WIRE-1a)", async () => {
  state.settings = { ...state.settings, siteMode: "live", allInRates: false };
  state.history = [{ ...event, before: { ...event.before, siteMode: "demo", allInRates: true } }];
  state.confirm.mockResolvedValue(false);
  await render(createElement(AdminSettingsView));
  await openHistory();
  await click(RESTORE);
  expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({
    description: expect.stringContaining("This also sets the guest website to Demo. It also turns on “Nightly rates include VAT and service charge”."),
  }));
  // A snapshot from before the switches existed keeps them, so nothing is said.
  state.history = [event];
  await render(createElement(AdminSettingsView));
  await click(RESTORE);
  expect(state.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ description: expect.not.stringContaining("guest website") }));
});

it("shows the owner the server's go-live refusal on a Business save and a restore, as production sends it (WIRE-1a)", async () => {
  // Production hides an error's message but keeps a ConvexError's data.
  const refusal = () => Object.assign(new ConvexError(LIVE_POLICY_ERROR), { message: "[CONVEX M(settings/settings:update)] [Request ID: 1] Server Error" });
  state.settings = { ...state.settings, siteMode: "live" };
  state.update.mockRejectedValue(refusal());
  state.restore.mockRejectedValue(refusal());
  await render(createElement(AdminSettingsView));
  await change("New name");
  await click("Save");
  expect(document.body.textContent).toContain(LIVE_POLICY_ERROR);
  expect(document.body.textContent).not.toContain("Server Error");
  await click("Discard");
  await openHistory();
  await click(RESTORE);
  expect(document.body.textContent).toContain(LIVE_POLICY_ERROR);
  expect(document.body.textContent).not.toContain("Server Error");
});

it("does not restore when the confirm is cancelled", async () => {
  state.confirm.mockResolvedValue(false);
  await render(createElement(AdminSettingsView));
  await openHistory();
  await click(RESTORE);
  expect(state.restore).not.toHaveBeenCalled();
});
it("discovers a deleted room and only subscribes to its history when the disclosure opens", async () => {
  state.records = [{ _id: "idx", entityType: "room", entityId: "room1", name: "Removed pool", slug: "pool", deleted: true }];
  state.history = [{ ...event, entityType: "room", entityId: "room1", kind: "deleted", before: { name: "Removed pool", imagePath: "/pool.jpg" }, after: null }];
  await render(createElement(ConfigurationHistoryRecords, { propertyId: "property1" as Id<"properties"> }));
  expect(document.body.textContent).toContain("Removed pool · Room · Deleted");
  expect(state.pageCalls.mock.calls.some(([name]) => name === "settings/recordHistory:list")).toBe(false);
  const disclosure = document.querySelector("details")!;
  await act(async () => {
    disclosure.open = true;
    disclosure.dispatchEvent(new Event("toggle"));
  });
  expect(state.pageCalls).toHaveBeenCalledWith("settings/recordHistory:list", { entityType: "room", entityId: "room1" });
  expect(document.body.textContent).toContain("pool.jpg");
});

it("shows readable booking rule changes in settings history", async () => {
  state.history = [{ ...event, before: { bookingRules: { minNights: 1, unpaidHoldMinutes: 30 } }, after: { bookingRules: { minNights: 3, unpaidHoldMinutes: 60 } } }];
  await render(createElement(RecordHistoryPanel, { entityType: "settings", entityId: "default" }));
  expect(document.body.textContent).toContain("Minimum nights: 3");
  expect(document.body.textContent).toContain("Unpaid hold (minutes): 60");
});
it("says the massage rules in the words of the settings screen", async () => {
  state.history = [{ ...event, before: { bookingRules: { beds: 0, whenBedsFull: "warn", firstPlace: "soonest" } }, after: { bookingRules: { beds: 6, whenBedsFull: "never", firstPlace: "fill_gaps" } } }];
  await render(createElement(RecordHistoryPanel, { entityType: "settings", entityId: "default" }));
  expect(document.body.textContent).toContain("Beds: No limit · When beds are full: Warn only · First place offered: Soonest");
  expect(document.body.textContent).toContain("Beds: 6 · When beds are full: Don’t allow · First place offered: Fill gaps");
});
it("saves booking rules using the settings revision and rejects invalid fields inline", async () => {
  state.tab = "bookingRules";
  await render(createElement(AdminSettingsView));
  expect(document.querySelector<HTMLInputElement>("#settings-bookingRules-unpaidHoldMinutes")?.value).toBe("30");
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.update).toHaveBeenCalledWith({ expectedRevision: 4, bookingRules: mergeSiteSettings(null).bookingRules });
  await act(async () => {
    const field = document.querySelector<HTMLInputElement>("#settings-bookingRules-unpaidHoldMinutes")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "2");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.update).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("whole number from 10 to 1440");
});

it("edits reply limits in the AI form, validates, saves all channels and discards drafts", async () => {
  state.tab = "ai";
  await render(createElement(AdminSettingsView));
  const field = (key: string) => document.querySelector<HTMLInputElement>(`[name="chatReplyLimits.${key}"]`)!;
  const edit = (key: string, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(key), value);
    field(key).dispatchEvent(new Event("input", { bubbles: true }));
  });
  for (const key of ["web", "line", "whatsapp", "facebook", "instagram"]) expect(field(key).value).toBe("500");
  expect(field("perChat").value).toBe("20");
  expect(document.body.textContent).toContain("Default 2,500/hr");
  expect(document.body.textContent).toContain("At the limit the AI stops answering: messages from the apps still reach your inbox, and website guests keep theirs to send later.");
  await edit("web", "600");
  expect(document.querySelector("output")?.textContent).toContain("2,600");
  await edit("web", "0");
  expect(document.querySelector('[data-testid="settings-save-bar"]')).not.toBeNull();
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.update).not.toHaveBeenCalled();
  expect(field("web").getAttribute("aria-invalid")).toBe("true");
  expect(document.body.textContent).toContain("whole number from 1 to 10000");
  await edit("web", "7"); await edit("line", "3");
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.update).toHaveBeenCalledWith({ expectedRevision: 4, ai: mergeSiteSettings(null).ai,
    chatReplyLimits: { web: 7, line: 3, whatsapp: 500, facebook: 500, instagram: 500, perChat: 20 } });
  expect(document.querySelector('[data-testid="settings-save-bar"]')).toBeNull();
  await edit("perChat", "2"); await click("Discard");
  expect(field("perChat").value).toBe("20");
  expect(field("web").value).toBe("7");
});
it("asks before turning on fast replies, explains the cost, and saves the choice", async () => {
  state.tab = "ai";
  await render(createElement(AdminSettingsView));
  const toggle = () => document.querySelector<HTMLInputElement>("#settings-ai-fastReplies")!;
  expect(toggle().checked).toBe(false);
  expect(document.body.textContent).toContain("2× OpenAI token rates");
  state.confirm.mockResolvedValueOnce(false);
  await act(async () => toggle().click());
  expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Turn on fast replies?", description: expect.stringContaining("up to 5×") }));
  expect(toggle().checked).toBe(false);
  state.confirm.mockResolvedValueOnce(true);
  await act(async () => toggle().click());
  expect(toggle().checked).toBe(true);
  await act(async () => document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(state.update).toHaveBeenCalledWith(expect.objectContaining({ ai: { ...mergeSiteSettings(null).ai, fastReplies: true } }));
  state.confirm.mockClear();
  await act(async () => toggle().click());
  expect(state.confirm).not.toHaveBeenCalled();
  expect(toggle().checked).toBe(false);
});
it("shows what each use of the AI runs on, why one is off, and fast replies only where they do something", async () => {
  state.tab = "ai";
  state.aiModels = {
    providers: [], fastReplies: false,
    guest: { model: "claude-haiku-5-5", provider: "Anthropic", problem: null }, planning: { model: "gpt-6.2-sol", provider: "OpenAI", problem: "OPENAI_API_KEY is missing" }, staff: { model: "z-ai/glm-5.3", provider: "OpenRouter", problem: "OPENROUTER_API_KEY is missing" },
  };
  state.history = [{ ...event, before: { ai: { tone: "Calm", maxWords: 80, fastReplies: true } }, after: { ai: { tone: "Calm", maxWords: 80, fastReplies: false } } }];
  state.confirm.mockResolvedValueOnce(false);
  await render(createElement(AdminSettingsView));
  const rows = [...document.querySelectorAll('[aria-label="AI models"] dl > div')].map((row) => row.textContent);
  expect(rows).toEqual(["Guest chatclaude-haiku-5-5 · Anthropic", "Guest planning questionsgpt-6.2-sol · OpenAIOff: not set upTechnical detailsOPENAI_API_KEY is missing", "Ask AIz-ai/glm-5.3 · OpenRouterOff: not set upTechnical detailsOPENROUTER_API_KEY is missing"]);
  expect(document.querySelector("#settings-ai-fastReplies")).toBeNull();
  // Nor does a restore warn about a price nobody pays.
  await openHistory();
  await click(RESTORE);
  expect(state.confirm).toHaveBeenCalledWith(expect.not.objectContaining({ description: expect.stringContaining("fast replies") }));
});
it.each(["ai", "business"])("warns about the cost when restoring settings on the %s tab would turn fast replies back on", async (tab) => {
  state.tab = tab;
  state.history = [{ ...event, before: { ai: { tone: "Calm", maxWords: 80, fastReplies: true } }, after: { ai: { tone: "Calm", maxWords: 80, fastReplies: false } } }];
  state.confirm.mockResolvedValueOnce(false);
  await render(createElement(AdminSettingsView));
  await openHistory();
  await click(RESTORE);
  expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining("This turns fast replies back on. OpenAI charges 2×") }));
  expect(state.restore).not.toHaveBeenCalled();
});
it("shows readable per-channel reply limit changes in history", async () => {
  state.history = [{ ...event, before: { chatReplyLimits: { web: 500, line: 500, perChat: 20 } }, after: { chatReplyLimits: { web: 7, line: 3, perChat: 2 } } }];
  await render(createElement(RecordHistoryPanel, { entityType: "settings", entityId: "default" }));
  expect(document.body.textContent).toContain("Reply limits");
  expect(document.body.textContent).toContain("Website visitors: 7");
  expect(document.body.textContent).toContain("LINE: 3");
  expect(document.body.textContent).toContain("Per chat: 2");
});
