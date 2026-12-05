// @vitest-environment happy-dom
// Chat reply drafts are kept per staff member and conversation for the browser tab (NAV-16,
// decision 1): switching chats, leaving Chats and reloading never ask and never lose the text.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";
import type { AdminSession } from "@/components/admin/admin-chat-types";

const mocks = vi.hoisted(() => ({
  userId: "user_a" as string | undefined,
  confirm: null as unknown as ReturnType<typeof vi.fn>,
  listResult: {} as unknown,
  details: new Map<string, unknown>(),
  transcript: { results: [], status: "Exhausted", loadMore: () => {} },
  empty: [] as unknown[],
}));
vi.mock("@/platform/auth", () => ({
  useAuth: () => ({ getToken: async () => "test-token", userId: mocks.userId }),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn() }),
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(reference);
    if (name === "messaging/adminChat:listSessions") return mocks.listResult;
    if (name === "messaging/adminChat:getSessionDetail") return mocks.details.get((args as { sessionId: string }).sessionId);
    return mocks.empty;
  },
  useQueries: (requests: Record<string, unknown>) =>
    Object.fromEntries(Object.keys(requests).map((key) => [key, key === "queue" ? undefined : mocks.listResult])),
  usePaginatedQuery: () => mocks.transcript,
}));
vi.mock("@/components/admin/ConfirmDialog", () => ({
  useConfirm: () => mocks.confirm,
}));
vi.mock("@/components/admin/BusinessFactFormDialog", () => ({
  BusinessFactFormDialog: () => null,
}));
// The composer, reduced to what staff touch: the reply box and Send.
vi.mock("@/components/admin/AdminSessionDetail", () => ({
  chronologicalTranscriptMessages: (messages: unknown[]) => messages,
  AdminSessionDetail: (props: { selectedSession: AdminSession | null; replyDraft: string; onReplyDraftChange: (value: string) => void; onSendReply: () => void }) =>
    createElement("section", { "data-selected": props.selectedSession?._id ?? "none" },
      createElement("textarea", { "aria-label": "Reply", value: props.replyDraft, onChange: (event: { target: { value: string } }) => props.onReplyDraftChange(event.target.value) }),
      createElement("button", { type: "button", onClick: props.onSendReply }, "Send")),
}));
import { ChatsView } from "@/components/admin/ChatsView";

function session(id: string): AdminSession {
  return { _id: id as AdminSession["_id"], channel: "web", createdAt: 1, isActive: false, adminStatus: "open", needsReply: true, latestGuestMessageId: `${id}-guest` as AdminSession["latestGuestMessageId"] };
}

let router: ReturnType<typeof adminRouter>;
function adminRouter(initial: string) {
  const root = createRootRoute({ component: () => createElement(Outlet) });
  const chats = createRoute({ getParentRoute: () => root, path: "/admin/chats", component: ChatsView });
  const hotel = createRoute({ getParentRoute: () => root, path: "/admin/hotel", component: () => createElement("h1", null, "Hotel bookings") });
  return createRouter({
    routeTree: root.addChildren([chats, hotel]),
    history: createMemoryHistory({ initialEntries: [initial] }),
    parseSearch: parseUrlSearch,
    stringifySearch: stringifyUrlSearch,
  });
}

async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

let reactRoot: Root;
function newRoot() {
  const node = document.createElement("div");
  document.body.append(node);
  reactRoot = createRoot(node);
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Desktop width: Chats opens the first conversation by itself.
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ channel: "web" }) })));
  mocks.userId = "user_a";
  mocks.confirm = vi.fn(async () => true);
  mocks.listResult = { sessions: [session("session-a"), session("session-b")], isDone: true, continueCursor: null };
  mocks.details = new Map(["session-a", "session-b"].map((id) => [id, { session: session(id), replyWindow: { applies: false } }]));
  sessionStorage.clear();
  newRoot();
});
afterEach(async () => {
  await act(async () => reactRoot.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Mounts the app afresh, as a reload does: everything but sessionStorage starts over. */
async function openChats(initial = "/admin/chats?session=session-a") {
  router = adminRouter(initial);
  await act(async () => {
    await router.load();
    reactRoot.render(createElement(RouterProvider, { router }));
  });
  await settle();
  expect(document.querySelector("#admin-chat-search"), document.body.textContent?.slice(0, 400)).not.toBeNull();
}
async function reload(initial?: string) {
  await act(async () => reactRoot.unmount());
  newRoot();
  await openChats(initial);
}
const reply = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reply"]')!;
const selected = () => document.querySelector("[data-selected]")?.getAttribute("data-selected");
const row = (id: string) => document.querySelector(`[data-session-id="${id}"]`)!;
const marked = (id: string) => row(id).textContent?.includes("Draft") ?? false;
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reply(), text);
    reply().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openRow(id: string) {
  await act(async () => row(id).querySelector("button")!.click());
  await settle();
  expect(selected()).toBe(id);
}

describe("chat reply drafts", () => {
  it("keeps each chat's draft when switching chats, without asking, and marks its row", async () => {
    await openChats();
    await type("Check-in is at 3 PM.");
    expect(marked("session-a")).toBe(false);
    await openRow("session-b");
    expect(reply().value).toBe("");
    expect(marked("session-a")).toBe(true);
    expect(marked("session-b")).toBe(false);
    await openRow("session-a");
    expect(reply().value).toBe("Check-in is at 3 PM.");
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("keeps the draft after leaving Chats and coming back, and after a reload", async () => {
    await openChats();
    await type("Check-in is at 3 PM.");
    await act(async () => {
      await router.navigate({ href: "/admin/hotel" });
    });
    await settle();
    expect(document.querySelector("h1")?.textContent).toBe("Hotel bookings");
    expect(mocks.confirm).not.toHaveBeenCalled();
    await act(async () => {
      await router.navigate({ href: "/admin/chats?session=session-a" });
    });
    await settle();
    expect(reply().value).toBe("Check-in is at 3 PM.");
    await reload("/admin/chats?session=session-b");
    expect(marked("session-a")).toBe(true);
    await openRow("session-a");
    expect(reply().value).toBe("Check-in is at 3 PM.");
  });

  it("clears the draft after a successful send", async () => {
    await openChats();
    await type("Check-in is at 3 PM.");
    await act(async () => document.querySelector<HTMLButtonElement>("section button")!.click());
    await settle();
    expect(fetch).toHaveBeenCalledOnce();
    expect(reply().value).toBe("");
    await reload("/admin/chats?session=session-b");
    expect(marked("session-a")).toBe(false);
    expect(sessionStorage.getItem("admin-reply-drafts:v1:user_a")).toBeNull();
  });

  it("never shows one staff member's draft to another on the same tab", async () => {
    await openChats();
    await type("Check-in is at 3 PM.");
    mocks.userId = "user_b";
    await reload();
    expect(reply().value).toBe("");
    expect(marked("session-a")).toBe(false);
    await openRow("session-b");
    expect(marked("session-a")).toBe(false);
    mocks.userId = "user_a";
    await reload();
    expect(reply().value).toBe("Check-in is at 3 PM.");
  });

  it("works without storage, keeping drafts while Chats stays open", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    await openChats();
    await type("Check-in is at 3 PM.");
    await openRow("session-b");
    expect(marked("session-a")).toBe(true);
    await openRow("session-a");
    expect(reply().value).toBe("Check-in is at 3 PM.");
  });
});
