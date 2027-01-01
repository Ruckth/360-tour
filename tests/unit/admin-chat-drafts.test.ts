// @vitest-environment happy-dom
// Chat reply drafts are kept per staff member and conversation for the browser tab (NAV-16,
// decision 1): switching chats, leaving Chats and reloading never ask and never lose the text.
// Drafts live in one store for the tab, so each test signs in as a new staff member, and a reload
// re-imports the app's modules (that store starts empty, as after a real reload).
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
function thrown<T>(value: T) {
  if (value instanceof Error) throw value;
  return value;
}
vi.mock("@clerk/tanstack-react-start", () => ({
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
    if (name === "messaging/adminChat:getSessionDetail") return thrown(mocks.details.get((args as { sessionId: string }).sessionId));
    return mocks.empty;
  },
  useQueries: (requests: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: { sessionId?: string } }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, key === "queue" ? undefined
      : getFunctionName(request.query) === "messaging/adminChat:lastSeen" ? []
      : getFunctionName(request.query) === "messaging/adminChat:getSessionDetail" ? mocks.details.get(request.args.sessionId!) : mocks.listResult])),
  // A chat that cannot be read fails both of its reads, as on the server.
  usePaginatedQuery: (_query: unknown, args: { sessionId: string } | "skip") => {
    if (args !== "skip") thrown(mocks.details.get(args.sessionId));
    return mocks.transcript;
  },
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
import { ChatsView as FirstChatsView } from "@/components/admin/ChatsView";

let ChatsView = FirstChatsView;
let run = 0;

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

/**
 * sessionStorage with the given methods failing, as when storage is blocked or full. It replaces the
 * window's getter: happy-dom keeps the methods it first handed out, so patching Storage.prototype
 * after any earlier use has no effect.
 */
function blockStorage(...methods: ("getItem" | "setItem" | "removeItem")[]) {
  const real = window.sessionStorage;
  const fail = (method: string) => {
    if (methods.includes(method as (typeof methods)[number])) throw new Error("blocked");
  };
  const blocked = {
    getItem: (key: string) => (fail("getItem"), real.getItem(key)),
    setItem: (key: string, value: string) => (fail("setItem"), real.setItem(key, value)),
    removeItem: (key: string) => (fail("removeItem"), real.removeItem(key)),
  };
  vi.spyOn(window, "sessionStorage", "get").mockReturnValue(blocked as unknown as Storage);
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
  mocks.userId = `user_${++run}`;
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
  vi.resetModules();
  ({ ChatsView } = await import("@/components/admin/ChatsView"));
  newRoot();
  await openChats(initial);
}
/** Leaves Chats for another admin page and comes back, without a reload. */
async function leaveAndReturn(to = "/admin/chats?session=session-a") {
  await act(async () => {
    await router.navigate({ href: "/admin/hotel" });
  });
  await settle();
  expect(document.querySelector("h1")?.textContent).toBe("Hotel bookings");
  await act(async () => {
    await router.navigate({ href: to });
  });
  await settle();
}
const storageKey = () => `admin-reply-drafts:v1:${mocks.userId}`;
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

describe("a chat that cannot be read (A04: 279)", () => {
  it("keeps the list, says so in the chat's place, and lets staff try again or open another", async () => {
    const good = mocks.details.get("session-a");
    mocks.details.set("session-a", new Error("Server Error"));
    await openChats();
    expect(row("session-b")).not.toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("This chat couldn’t load.");
    mocks.details.set("session-a", good);
    await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
    await settle();
    expect(selected()).toBe("session-a");
    await openRow("session-b");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});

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
    await leaveAndReturn();
    expect(mocks.confirm).not.toHaveBeenCalled();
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
    expect(sessionStorage.getItem(storageKey())).toBeNull();
  });

  it("never shows one staff member's draft to another on the same tab", async () => {
    const first = mocks.userId!;
    await openChats();
    await type("Check-in is at 3 PM.");
    mocks.userId = `${first}_next`;
    await reload();
    expect(reply().value).toBe("");
    expect(marked("session-a")).toBe(false);
    await openRow("session-b");
    expect(marked("session-a")).toBe(false);
    mocks.userId = first;
    await reload();
    expect(reply().value).toBe("Check-in is at 3 PM.");
  });

  it("works without storage, keeping drafts across chats and leaving Chats until the tab reloads", async () => {
    blockStorage("getItem", "setItem", "removeItem");
    await openChats();
    await type("Check-in is at 3 PM.");
    await openRow("session-b");
    expect(marked("session-a")).toBe(true);
    await leaveAndReturn("/admin/chats?session=session-b");
    expect(marked("session-a")).toBe(true);
    await openRow("session-a");
    expect(reply().value).toBe("Check-in is at 3 PM.");
    await act(async () => document.querySelector<HTMLButtonElement>("section button")!.click());
    await settle();
    expect(fetch).toHaveBeenCalledOnce();
    expect(reply().value).toBe("");
  });

  it("never brings back a sent reply on reload when storage won't remove it", async () => {
    await openChats();
    await type("Check-in is at 3 PM.");
    expect(JSON.parse(sessionStorage.getItem(storageKey())!)).toMatchObject({ "session-a": { draft: "Check-in is at 3 PM." } });
    blockStorage("removeItem");
    await act(async () => document.querySelector<HTMLButtonElement>("section button")!.click());
    await settle();
    expect(fetch).toHaveBeenCalledOnce();
    await reload();
    expect(reply().value).toBe("");
    expect(marked("session-a")).toBe(false);
  });
});
