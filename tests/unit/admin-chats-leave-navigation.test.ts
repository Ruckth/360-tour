// @vitest-environment happy-dom
// Leaving Chats from the sidebar must land on the chosen page. The real router and navigation
// adapter are used here: the bug lives in how a still-mounted page reads a pending navigation.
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
  page: [] as unknown[],
  detail: null as unknown,
  // Stable like Convex: an unchanged subscription returns the same object between renders.
  transcript: { results: [], status: "Exhausted", loadMore: () => {} },
  empty: [] as unknown[],
  listResult: {} as unknown,
}));
vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ getToken: async () => "test-token" }),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn() }),
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(reference);
    if (name === "messaging/adminChat:listSessions") return mocks.listResult;
    if (name === "messaging/adminChat:getSessionDetail") return mocks.detail;
    return mocks.empty;
  },
  useQueries: (requests: Record<string, { query: Parameters<typeof getFunctionName>[0] }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query }]) => [key, key === "queue" ? undefined
      : getFunctionName(query) === "messaging/adminChat:lastSeen" ? []
      : getFunctionName(query) === "messaging/adminChat:getSessionDetail" ? mocks.detail : mocks.listResult])),
  usePaginatedQuery: () => mocks.transcript,
}));
vi.mock("@/components/admin/ConfirmDialog", () => ({
  useConfirm: () => async () => true,
}));
vi.mock("@/components/admin/BusinessFactFormDialog", () => ({
  BusinessFactFormDialog: () => null,
}));
vi.mock("@/components/admin/AdminSessionDetail", () => ({
  chronologicalTranscriptMessages: (messages: unknown[]) => messages,
  AdminSessionDetail: (props: { selectedSession: AdminSession | null }) =>
    createElement("div", { "data-selected": props.selectedSession?._id ?? "none" }),
}));
import { ChatsView } from "@/components/admin/ChatsView";

function session(id: string): AdminSession {
  return { _id: id as AdminSession["_id"], channel: "web", createdAt: 1, isActive: false, adminStatus: "open", needsReply: true };
}

function adminRouter(initial: string) {
  const root = createRootRoute({ component: () => createElement(Outlet) });
  const chats = createRoute({ getParentRoute: () => root, path: "/admin/chats", component: ChatsView });
  const hotel = createRoute({
    getParentRoute: () => root,
    path: "/admin/hotel",
    component: () => createElement("h1", null, "Hotel bookings"),
  });
  // A page that takes a moment to load keeps Chats on screen while the navigation is pending.
  const slow = createRoute({
    getParentRoute: () => root,
    path: "/admin/slow",
    loader: () => new Promise((resolve) => setTimeout(resolve, 500)),
    component: () => createElement("h1", null, "Slow page"),
  });
  return createRouter({
    routeTree: root.addChildren([chats, hotel, slow]),
    history: createMemoryHistory({ initialEntries: [initial] }),
    parseSearch: parseUrlSearch,
    stringifySearch: stringifyUrlSearch,
  });
}

// Lets router transactions, effects, promise chains and debounce timers run to completion.
async function settle(ms = 0) {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }
}

let reactRoot: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Desktop width: Chats opens the first conversation by itself.
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  mocks.page = [session("session-a"), session("session-b")];
  mocks.listResult = { sessions: mocks.page, isDone: true, continueCursor: null };
  mocks.detail = { session: session("session-a"), replyWindow: { applies: false } };
  const node = document.createElement("div");
  document.body.append(node);
  reactRoot = createRoot(node);
});
afterEach(async () => {
  await act(async () => {
    reactRoot.unmount();
  });
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function openChats(initial = "/admin/chats") {
  const router = adminRouter(initial);
  await act(async () => {
    await router.load();
    reactRoot.render(createElement(RouterProvider, { router }));
  });
  await settle();
  // A render error would show the router's error screen and make every check below pass vacuously.
  expect(document.querySelector("#admin-chat-search"), document.body.textContent?.slice(0, 400)).not.toBeNull();
  return router;
}

describe("leaving Chats", () => {
  it("opens the first chat on desktop when the URL names none", async () => {
    const router = await openChats();
    expect(router.state.location.pathname).toBe("/admin/chats");
    expect(router.state.location.search).toMatchObject({ session: "session-a" });
  });

  it("lands on the page chosen in the sidebar instead of bouncing back to Chats", async () => {
    const router = await openChats();
    await act(async () => {
      await router.navigate({ href: "/admin/hotel" });
    });
    await settle();
    expect(router.state.location.pathname).toBe("/admin/hotel");
    expect(document.querySelector("h1")?.textContent).toBe("Hotel bookings");
  });

  it("still opens the first chat when the URL has a trailing slash", async () => {
    const router = await openChats("/admin/chats/");
    expect(router.state.location.search).toMatchObject({ session: "session-a" });
  });

  it("lands on the chosen page after an alert deep link moved Chats to the chat's queue", async () => {
    // A chat that no longer needs a reply: the deep link is rewritten to the Done queue.
    mocks.detail = { session: { ...session("session-a"), adminStatus: "resolved", needsReply: false }, replyWindow: { applies: false } };
    const router = await openChats("/admin/chats?session=session-a");
    expect(router.state.location.search).toMatchObject({ state: "done", view: "all", session: "session-a" });
    expect(document.querySelector("[data-selected]")?.getAttribute("data-selected")).toBe("session-a");
    await act(async () => {
      await router.navigate({ href: "/admin/hotel" });
    });
    await settle();
    expect(router.state.location.pathname).toBe("/admin/hotel");
  });

  it("keeps Chats on its own chat while a slow page loads, then lands there", async () => {
    const router = await openChats();
    await act(async () => {
      void router.navigate({ href: "/admin/slow" });
    });
    await settle(20);
    // Still loading: Chats stays as it was instead of reacting to the next page's URL.
    expect(document.querySelector("[data-selected]")?.getAttribute("data-selected")).toBe("session-a");
    await settle(150);
    expect(router.state.location.pathname).toBe("/admin/slow");
    expect(document.querySelector("h1")?.textContent).toBe("Slow page");
  });

  it("drops a search write that fires while the next page is still loading", async () => {
    const router = await openChats();
    const input = document.querySelector<HTMLInputElement>("#admin-chat-search")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "villa");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      void router.navigate({ href: "/admin/slow" });
    });
    // The 300 ms search debounce fires before the 500 ms page load finishes.
    await settle(150);
    expect(router.state.location.pathname).toBe("/admin/slow");
  });
});
