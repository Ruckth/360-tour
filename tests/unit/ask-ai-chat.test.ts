// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { ConvexError } from "convex/values";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffAccessView } from "@/components/admin/admin-access";
import type { AskAiChange, AskAiTask } from "@/components/admin/ask-ai/ask-ai-types";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { starterKeys } from "@/components/admin/ask-ai/AskAiChat";
import { AskAiView, recentThreadId } from "@/components/admin/ask-ai/AskAiView";
import { chatTimeline, openChoices } from "@/components/admin/ask-ai/chat-timeline";
import type { ChatMessage } from "@/components/admin/ask-ai/use-ask-ai-chat";
import { serverView } from "../support/ask-ai-view";
import en from "../../messages/commerce/en.json";

/* Ask AI chat · the message box, bubbles, the typing dots, quick replies, starters and the Chats list. */

type ServerMessage = { _id: string; role: "staff" | "assistant"; text: string; createdAt: number; notice: string | null; choices: string[] | null; changeId: string | null; howTo: ChatMessage["howTo"] };
type ServerThread = { _id: string; title: string; pendingSince: number | null; messages: ServerMessage[]; changes: AskAiChange[] };

const mocks = vi.hoisted(() => ({
  chatEnabled: true as boolean | undefined,
  threads: [] as { _id: string; title: string; updatedAt: number; pendingSince: number | null }[] | undefined,
  recent: [] as unknown[],
  /** Another page of chats waits on the server ("Show older chats"). */
  moreThreads: false,
  loadMoreThreads: vi.fn((count: number) => { void count; }),
  threadById: {} as Record<string, unknown>,
  /** The words of the answer being written (concierge/liveWords:shown), and the threads asked about. */
  words: "" as string | undefined,
  wordsFor: [] as string[],
  send: vi.fn(async (args: unknown) => { void args; return { threadId: "t-new", messageId: "m-new" }; }),
  newThread: vi.fn(async (args: unknown) => { void args; return "t-empty"; }),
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
  usePaginatedQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (!getFunctionName(reference).endsWith("staffAssistant:threads")) return { results: mocks.recent, status: "Exhausted", loadMore: () => {} };
    if (args === "skip" || mocks.threads === undefined) return { results: [], status: "LoadingFirstPage", loadMore: () => {} };
    return { results: mocks.threads, status: mocks.moreThreads ? "CanLoadMore" : "Exhausted", loadMore: mocks.loadMoreThreads };
  },
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: Record<string, string> | "skip") => {
    const name = getFunctionName(reference);
    if (args === "skip") return undefined;
    if (name.endsWith("staffAssistant:status")) return mocks.chatEnabled === undefined ? undefined : { chatEnabled: mocks.chatEnabled };
    if (name.endsWith("staffAssistant:thread")) return mocks.threadById[args.threadId] ?? null;
    if (name.endsWith("liveWords:shown")) { mocks.wordsFor.push(args.threadId); return mocks.words; }
    if (name.endsWith(":get")) return undefined;
    if (name.endsWith(":openPastWindow")) return [];
    return [task];
  },
  useMutation: (reference: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(reference).split(":")[1] as "send" | "newThread" | "prepare" | "prepareUndo" | "confirm" | "cancel";
    return mocks[name];
  },
}));

const NOW = Date.now();
const task: AskAiTask = { kind: "resume_waiting_email", op: "run", impact: "normal", undo: "none", ownerOnly: true, typedField: null };
function change(over: Partial<AskAiChange> = {}): AskAiChange {
  return {
    id: "c1", kind: "resume_waiting_email", op: "run", impact: "normal", status: "pending",
    rows: [{ label: "waitingEmails", value: { type: "count", count: 37 } }],
    result: null, progress: null, progressAt: null, claimedAt: null,
    createdAt: NOW - 60_000, expiresAt: NOW + 9 * 60_000, resolvedAt: null, requesterName: "Narin", mine: true, source: "assistant",
    undoOf: null, undoneBy: null, undoChain: { role: null, latest: null, inPlace: true }, undo: { kind: "none" }, undoable: false, undoRefusal: null, cancelReason: null,
    refusal: null, typed: null, args: {}, ...over,
  };
}
const message = (id: string, role: "staff" | "assistant", text: string, createdAt: number, over: Partial<ServerMessage> = {}): ServerMessage =>
  ({ _id: id, role, text, createdAt, notice: null, choices: null, changeId: null, howTo: null, ...over });

/** Puts a thread on the server and makes it the latest, so the page opens it. */
function serve(thread: ServerThread) {
  mocks.threadById[thread._id] = { ...thread, changes: thread.changes.map(serverView) };
  mocks.threads = [{ _id: thread._id, title: thread.title, updatedAt: NOW - 1_000, pendingSince: thread.pendingSince }, ...(mocks.threads ?? [])];
}

function access(): StaffAccessView {
  return {
    email: null, role: "owner", companyScope: true, branches: [], pendingInvitation: null, marketingInvitation: null, marketingRole: null,
    cashierRules: DEFAULT_CASHIER_RULES,
    capabilities: { checkout: true, approve: true, operations: true, manageTeam: true, settings: true, bookings: true, services: true, customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: true },
  };
}

let root: Root;
const show = () => {
  const config = { locale: "en", timeZone: "Asia/Bangkok", messages: en } as Omit<ComponentProps<typeof IntlProvider>, "children">;
  return act(async () => root.render(createElement(IntlProvider, config as ComponentProps<typeof IntlProvider>, createElement(StaffAccessProvider, { access: access() }, createElement(AskAiView)))));
};
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button, a[href*='thread=']")];
const button = (name: string | RegExp) => buttons().find((b) => {
  const label = b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "";
  return typeof name === "string" ? label === name || b.textContent?.trim() === name : name.test(label);
});
const click = (name: string | RegExp) => act(async () => { expect(button(name), String(name)).toBeTruthy(); button(name)!.click(); });
const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message to Ask AI"]');
/** The conversation list, found through the heading that names it. */
const conversation = () => {
  const heading = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Conversation");
  return heading ? document.querySelector<HTMLOListElement>(`ol[aria-labelledby="${heading.id}"]`) : null;
};
async function type(value: string) {
  const input = box()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => { box()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.chatEnabled = true;
  mocks.threads = [];
  mocks.recent = [];
  mocks.moreThreads = false;
  mocks.threadById = {};
  mocks.words = "";
  mocks.wordsFor = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("the chat", () => {
  it("starts a new chat with starters, the message box, Tasks beside it, and Chats and New chat in the header", async () => {
    await show();
    expect(text()).toContain(en.Commerce.assistant.chat.empty.title);
    expect(button("Resume the emails waiting after maintenance")).toBeTruthy();
    expect(button("Undo my last change")).toBeTruthy();
    expect(box()).toBeTruthy();
    expect(text()).toContain("AI can make mistakes. Check the card before you confirm.");
    expect(button("Chats")).toBeTruthy();
    expect(button("New chat")?.disabled).toBe(true);
    expect(button("Tasks")).toBeTruthy();
    // The phone switch names the chat, not the cards.
    expect(buttons().filter((b) => b.hasAttribute("aria-pressed")).map((b) => b.textContent)).toEqual(["Chat", "Recent changes"]);
  });

  it("Enter sends (Shift+Enter does not), then the chat it started opens", async () => {
    await show();
    await type("Resume the waiting email");
    await press("Enter", { shiftKey: true });
    expect(mocks.send).not.toHaveBeenCalled();
    serve({ _id: "t-new", title: "Resume the waiting email", pendingSince: NOW, messages: [message("m1", "staff", "Resume the waiting email", NOW)], changes: [] });
    await press("Enter");
    expect(mocks.send).toHaveBeenCalledWith({ text: "Resume the waiting email" });
    expect(box()!.value).toBe("");
    expect(text()).toContain("Resume the waiting email");
    expect(document.querySelector('[role="status"][aria-label="Ask AI is replying…"]')).toBeTruthy();
  });

  it("a starter sends its words and leaves the keyboard in the message box", async () => {
    await show();
    await click("Undo my last change");
    expect(mocks.send).toHaveBeenCalledWith({ text: "Undo my last change" });
    expect(document.activeElement).toBe(box());
  });

  it("reads out a reply, its card and a notice as they arrive, but not the thread it opens with", async () => {
    const opening = [message("m1", "staff", "Hi", NOW - 9_000), message("m2", "assistant", "Hello, what do you need?", NOW - 8_000)];
    serve({ _id: "t1", title: "Hi", pendingSince: null, messages: opening, changes: [] });
    await show();
    const live = () => document.querySelector('[aria-live="polite"]')?.textContent;
    expect(live()).toBe("");

    const reply = [...opening, message("m3", "staff", "Resume the emails", NOW - 3_000), message("m4", "assistant", "Here is the card.", NOW - 2_000, { changeId: "c1" })];
    mocks.threadById.t1 = { _id: "t1", title: "Hi", pendingSince: null, messages: reply, changes: [serverView(change({ id: "c1", createdAt: NOW - 2_500 }))] };
    await show();
    expect(live()).toBe("Ask AI: Here is the card. New card: Resume waiting email");

    const notice = [...reply, message("m5", "staff", "Again", NOW - 1_000), message("m6", "assistant", "", NOW - 500, { notice: "unavailable" })];
    mocks.threadById.t1 = { ...(mocks.threadById.t1 as object), messages: notice };
    await show();
    expect(live()).toBe("Ask AI: AI is unavailable. Use the Tasks menu.");
  });

  it("shows bubbles in order with the AI's card under its reply, and words notices in the viewer's language", async () => {
    serve({
      _id: "t1", title: "Resume", pendingSince: null,
      messages: [
        message("m1", "staff", "Resume the waiting email", NOW - 50_000),
        message("m2", "assistant", "Here is the card.", NOW - 40_000, { changeId: "c1" }),
        message("m3", "staff", "And again?", NOW - 30_000),
        message("m4", "assistant", "", NOW - 20_000, { notice: "unavailable" }),
      ],
      changes: [change({ id: "c1", createdAt: NOW - 45_000 })],
    });
    await show();
    const rows = [...conversation()!.querySelectorAll(":scope > li")].map((li) => li.textContent ?? "");
    expect(rows).toHaveLength(5);
    expect(rows[0]).toContain("Resume the waiting email");
    expect(rows[1]).toContain("Here is the card.");
    expect(rows[2]).toContain("Resume waiting email");
    expect(rows[2]).toContain("Confirm");
    expect(rows[4]).toContain("AI is unavailable. Use the Tasks menu.");
    expect(button("Send")?.disabled).toBe(true);
  });

  it("while the AI answers: typing dots, no quick replies, Send off; afterwards its question offers quick replies", async () => {
    const question = message("m2", "assistant", "Which product keeps the SKU?", NOW - 1_000, { choices: ["New label", "Old label"] });
    serve({ _id: "t1", title: "SKU", pendingSince: NOW - 2_000, messages: [message("m1", "staff", "Move the SKU", NOW - 5_000), question], changes: [] });
    await show();
    expect(document.querySelector('[role="status"][aria-label="Ask AI is replying…"]')).toBeTruthy();
    expect(button("New label")).toBeUndefined();
    await type("hello");
    expect(button("Send")?.disabled).toBe(true);

    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    mocks.threads = [];
    serve({ _id: "t1", title: "SKU", pendingSince: null, messages: [message("m1", "staff", "Move the SKU", NOW - 5_000), question], changes: [] });
    await show();
    expect(document.querySelector('[role="status"][aria-label="Ask AI is replying…"]')).toBeNull();
    await click("Old label");
    expect(mocks.send).toHaveBeenCalledWith({ text: "Old label", threadId: "t1" });
    expect(document.activeElement).toBe(box());
  });

  it("shows the answer while it is written, in place of the dots, and reads out only the finished one", async () => {
    const asked = message("m1", "staff", "How many bottles?", NOW - 5_000);
    const spoken = () => document.querySelector('[aria-live="polite"][aria-atomic="true"]')?.textContent;
    const dots = () => document.querySelector('[role="status"][aria-label="Ask AI is replying…"]');
    serve({ _id: "t1", title: "Stock", pendingSince: NOW - 2_000, messages: [asked], changes: [] });
    await show();
    expect(dots()).toBeTruthy();

    mocks.words = "There are twelve bottles\nat the";
    await show();
    expect(dots()).toBeNull();
    const row = conversation()!.lastElementChild!;
    expect(row.textContent).toBe("Ask AI is replying… There are twelve bottles\nat the");
    // Line breaks are kept, as in the finished reply.
    expect(row.querySelector(".whitespace-pre-wrap")).toBeTruthy();
    expect(spoken()).toBe("");
    expect(button("Send")?.disabled).toBe(true);

    mocks.wordsFor = [];
    serve({ _id: "t1", title: "Stock", pendingSince: null, messages: [asked, message("m2", "assistant", "There are twelve bottles\nat the spa.", NOW)], changes: [] });
    await show();
    expect(conversation()!.children).toHaveLength(2);
    expect(spoken()).toBe("Ask AI: There are twelve bottles\nat the spa.");
    // Nobody asks for words between two answers.
    expect(mocks.wordsFor).toEqual([]);
  });

  it("follows the words down only while the person is near the end of the chat", async () => {
    const scrolled = vi.fn();
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(scrolled);
    const end = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const endAt = (below: number) => end.mockReturnValue({ bottom: window.innerHeight + below } as DOMRect);
    serve({ _id: "t1", title: "Stock", pendingSince: NOW - 2_000, messages: [message("m1", "staff", "How many bottles?", NOW - 5_000)], changes: [] });
    await show();
    scrolled.mockClear();
    endAt(40);
    mocks.words = "There are twelve bottles";
    await show();
    expect(scrolled).toHaveBeenCalledTimes(1);
    endAt(600);
    mocks.words = "There are twelve bottles at the spa";
    await show();
    expect(scrolled).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("a refused message keeps the text and says why", async () => {
    serve({ _id: "t1", title: "Hi", pendingSince: null, messages: [message("m1", "staff", "Hi", NOW - 5_000), message("m2", "assistant", "Hello", NOW - 4_000)], changes: [] });
    mocks.send.mockRejectedValueOnce(new ConvexError({ code: "rate_limited", message: "Too many messages this hour. Try again later." }));
    await show();
    await type("One more");
    await press("Enter");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Too many messages this hour. Try again later.");
    expect(box()!.value).toBe("One more");
  });

  it("a Tasks-menu card goes into the open chat, or a new one when none is open", async () => {
    await show();
    await click("Tasks");
    await click(/Resume waiting email/);
    await click("Prepare card");
    expect(mocks.newThread).toHaveBeenCalledTimes(1);
    expect(mocks.prepare).toHaveBeenCalledWith({ request: { kind: "resume_waiting_email", args: {} }, threadId: "t-empty" });
  });

  it("Chats lists this person's chats and opens one; New chat starts over", async () => {
    serve({ _id: "t-old", title: "Older chat", pendingSince: null, messages: [message("m0", "staff", "Older question", NOW - 90_000)], changes: [] });
    serve({ _id: "t1", title: "Latest chat", pendingSince: null, messages: [message("m1", "staff", "Latest question", NOW - 5_000)], changes: [] });
    await show();
    expect(text()).toContain("Latest question");
    await click("Chats");
    expect(text()).toContain("Older chat");
    await click(/Older chat/);
    expect(text()).toContain("Older question");
    expect(text()).not.toContain("Latest question");
    await click("New chat");
    expect(text()).toContain(en.Commerce.assistant.chat.empty.title);
    // New chat is now disabled (this is a new chat), so the keyboard moves to the message box, not to the page.
    expect(button("New chat")?.disabled).toBe(true);
    expect(document.activeElement).toBe(box());
  });

  it("Chats shows older chats a page at a time", async () => {
    serve({ _id: "t1", title: "Latest chat", pendingSince: null, messages: [message("m1", "staff", "Latest question", NOW - 5_000)], changes: [] });
    mocks.moreThreads = true;
    await show();
    await click("Chats");
    await click("Show older chats");
    expect(mocks.loadMoreThreads).toHaveBeenCalledWith(30);
    mocks.moreThreads = false;
    await show();
    expect(button("Show older chats")).toBeUndefined();
  });

  it("after sending with the Send button the keyboard stays in the message box", async () => {
    serve({ _id: "t1", title: "Hi", pendingSince: null, messages: [message("m1", "staff", "Hi", NOW - 5_000), message("m2", "assistant", "Hello", NOW - 4_000)], changes: [] });
    await show();
    await type("Resume the waiting email");
    await click("Send");
    expect(mocks.send).toHaveBeenCalledWith({ text: "Resume the waiting email", threadId: "t1" });
    expect(box()!.value).toBe("");
    expect(button("Send")?.disabled).toBe(true);
    expect(document.activeElement).toBe(box());
  });

  it("says maintenance in the cards' words when a message is refused for it", async () => {
    serve({ _id: "t1", title: "Hi", pendingSince: null, messages: [message("m1", "staff", "Hi", NOW - 5_000)], changes: [] });
    mocks.send.mockRejectedValueOnce(new ConvexError({ code: "MAINTENANCE", message: "The resort is temporarily unavailable for maintenance." }));
    await show();
    await type("Hello");
    await press("Enter");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(en.Commerce.assistant.reasons.maintenance_on);
  });

  it("names the conversation with a heading, so a card's heading sits under it", async () => {
    serve({ _id: "t1", title: "Resume", pendingSince: null, messages: [message("m1", "staff", "Resume", NOW - 5_000), message("m2", "assistant", "Here.", NOW - 4_000, { changeId: "c1" })], changes: [change({ id: "c1", createdAt: NOW - 4_500 })] });
    await show();
    const heading = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Conversation");
    expect(heading?.className).toContain("sr-only");
    const cardHeading = conversation()!.querySelector("h3");
    expect(cardHeading).toBeTruthy();
    expect(heading!.compareDocumentPosition(cardHeading!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the typing dots exactly while the server says a turn is pending, whatever this device's clock says", async () => {
    // A device clock 5 minutes behind or ahead of the server's start time: the server still has the turn open.
    for (const pendingSince of [NOW + 5 * 60_000, NOW - 5 * 60_000]) {
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      mocks.threads = [];
      serve({ _id: "t1", title: "Hi", pendingSince, messages: [message("m1", "staff", "Hi", NOW - 1_000)], changes: [] });
      await show();
      expect(document.querySelector('[role="status"][aria-label="Ask AI is replying…"]'), String(pendingSince)).toBeTruthy();
      await type("hello");
      expect(button("Send")?.disabled).toBe(true);
    }
    // Once the server clears it (the reply, or its close of a turn that never finished), the chat opens again.
    mocks.threadById.t1 = { ...(mocks.threadById.t1 as object), pendingSince: null, messages: [message("m1", "staff", "Hi", NOW - 1_000), message("m2", "assistant", "", NOW, { notice: "unavailable" })] };
    await show();
    expect(document.querySelector('[role="status"][aria-label="Ask AI is replying…"]')).toBeNull();
    expect(button("Send")?.disabled).toBe(false);
  });

  it("reads the same words twice when the same notice arrives twice", async () => {
    const opening = [message("m1", "staff", "Hi", NOW - 9_000), message("m2", "assistant", "Hello", NOW - 8_000)];
    serve({ _id: "t1", title: "Hi", pendingSince: null, messages: opening, changes: [] });
    await show();
    const live = () => document.querySelector('[aria-live="polite"]')!;
    const first = [...opening, message("m3", "staff", "Again", NOW - 3_000), message("m4", "assistant", "", NOW - 2_000, { notice: "unavailable" })];
    mocks.threadById.t1 = { ...(mocks.threadById.t1 as object), messages: first };
    await show();
    const said = live().firstElementChild;
    expect(said?.textContent).toBe("Ask AI: AI is unavailable. Use the Tasks menu.");
    mocks.threadById.t1 = { ...(mocks.threadById.t1 as object), messages: [...first, message("m5", "staff", "Again", NOW - 1_000), message("m6", "assistant", "", NOW - 500, { notice: "unavailable" })] };
    await show();
    // A new node with the same words: screen readers announce an addition, where an unchanged text node says nothing.
    expect(live().firstElementChild).not.toBe(said);
    expect(live().textContent).toBe("Ask AI: AI is unavailable. Use the Tasks menu.");
  });

  it("does not send while the chat list is still loading, so a message never starts a new chat by mistake", async () => {
    mocks.threads = undefined;
    await show();
    await type("Resume the waiting email");
    expect(button("Send")?.disabled).toBe(true);
    await press("Enter");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("keeps the owner's own cards made outside any chat reachable above the conversation while they wait or run", async () => {
    mocks.recent = [
      serverView(change({ id: "loose", source: "menu", createdAt: NOW - 30_000 })),
      serverView(change({ id: "running", source: "menu", status: "running", claimedAt: NOW - 5_000, createdAt: NOW - 20_000 })),
      serverView(change({ id: "in-chat", source: "assistant", threadId: "t1", createdAt: NOW - 10_000 })),
      serverView(change({ id: "done", source: "menu", status: "confirmed", resolvedAt: NOW - 1_000, createdAt: NOW - 40_000 })),
      // Another owner's waiting card has no buttons for this person, so it stays in Recent changes only.
      serverView(change({ id: "theirs", source: "menu", mine: false, requesterName: "Somchai", createdAt: NOW - 25_000 })),
    ];
    serve({ _id: "t1", title: "Hi", pendingSince: null, messages: [message("m1", "staff", "Hi", NOW - 9_000)], changes: [] });
    await show();
    const outside = document.querySelector('section[aria-labelledby="ask-ai-outside-title"]');
    expect(outside?.textContent).toContain("Not in a chat");
    expect([...outside!.querySelectorAll("[data-change]")].map((card) => card.getAttribute("data-change"))).toEqual(["loose", "running"]);
    // Once nothing waits outside a chat, the group goes away.
    mocks.recent = [serverView(change({ id: "done", source: "menu", status: "confirmed", resolvedAt: NOW - 1_000 }))];
    await show();
    expect(document.querySelector('section[aria-labelledby="ask-ai-outside-title"]')).toBeNull();
  });

  it("waits for the chat's status before showing either the chat or the cards, so neither flashes", async () => {
    mocks.chatEnabled = undefined;
    await show();
    expect(box()).toBeNull();
    expect(button("Tasks")).toBeUndefined();
    expect(button("Chats")).toBeUndefined();
    expect(document.querySelector('[role="status"]')?.textContent).toContain(en.Commerce.assistant.page.loading);
  });

  it("with the chat off (ASK_AI_ENABLED not 1) the page is the cards alone, and Tasks still works", async () => {
    mocks.chatEnabled = false;
    await show();
    expect(box()).toBeNull();
    expect(button("Chats")).toBeUndefined();
    expect(buttons().filter((b) => b.hasAttribute("aria-pressed")).map((b) => b.textContent)).toEqual(["Cards", "Recent changes"]);
    await click("Tasks");
    await click(/Resume waiting email/);
    await click("Prepare card");
    expect(mocks.newThread).not.toHaveBeenCalled();
    expect(mocks.prepare).toHaveBeenCalledWith({ request: { kind: "resume_waiting_email", args: {} } });
  });
});

describe("chat rules", () => {
  const msg = (id: string, role: "staff" | "assistant", createdAt: number, over: Partial<ChatMessage> = {}): ChatMessage =>
    ({ id, role, text: id, notice: null, choices: null, changeId: null, howTo: null, createdAt, ...over });

  it("puts a card under the reply that names it, and other cards at the moment they were made", () => {
    const items = chatTimeline(
      [msg("ask", "staff", 1), msg("reply", "assistant", 5, { changeId: "ai" }), msg("again", "staff", 10), msg("reply2", "assistant", 12, { changeId: "ai" })],
      [change({ id: "ai", createdAt: 3 }), change({ id: "menu", source: "menu", createdAt: 8 }), change({ id: "undo", source: "menu", undoOf: "x", createdAt: 20 })],
    );
    expect(items.map((item) => (item.type === "card" ? `card:${item.change.id}${item.fromMenu ? ":menu" : ""}` : item.message.id)))
      .toEqual(["ask", "reply", "card:ai", "card:menu:menu", "again", "reply2", "card:undo"]);
  });

  it("offers quick replies only on the newest message, from the AI, while nothing is pending", () => {
    const asked = [msg("ask", "staff", 1), msg("q", "assistant", 2, { choices: ["A", "B"] })];
    expect(openChoices(asked, false)).toEqual(["A", "B"]);
    expect(openChoices(asked, true)).toEqual([]);
    expect(openChoices([...asked, msg("pick", "staff", 3)], false)).toEqual([]);
  });

  it("reopens the latest chat only while it was active in the last day", () => {
    const chat = (updatedAt: number) => ({ id: "t", title: "", updatedAt, pendingSince: null });
    expect(recentThreadId([chat(NOW - 3_600_000)], NOW)).toBe("t");
    expect(recentThreadId([chat(NOW - 2 * 86_400_000)], NOW)).toBeNull();
    expect(recentThreadId([], NOW)).toBeNull();
  });

  it("starters: one per task with a sample request, then undo", () => {
    const has = (key: string) => key === "chat.starters.resume_waiting_email";
    expect(starterKeys([task, { ...task, kind: "no_sample" }], has)).toEqual(["chat.starters.resume_waiting_email", "chat.starters.undo"]);
    expect(starterKeys(undefined, has)).toEqual(["chat.starters.undo"]);
    // The how-to question comes first, only while guides are on.
    expect(starterKeys(undefined, has, true)).toEqual(["chat.starters.howTo", "chat.starters.undo"]);
  });
});
