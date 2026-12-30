// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { AdminSession } from "@/components/admin/admin-chat-types";

type DetailProps = {
  selectedSession: AdminSession | null;
  actions: ReactNode;
  replyAction: ReactNode;
  followUp: ReactNode;
  compact?: boolean;
  replyDraft: string;
  onReplyDraftChange: (value: string) => void;
  onSendReply: () => Promise<void>;
  replyPending: boolean;
  replyStatus: string | null;
};

const mocks = vi.hoisted(() => ({
  search: new URLSearchParams("view=all&session=session-a"),
  // Set when the router has taken a navigation that the page hasn't rendered yet.
  latestSearch: null as string | null,
  replace: vi.fn(),
  mutation: vi.fn(),
  action: vi.fn(async () => ({type: "unlimited", used: 0})),
  convex: {query: vi.fn()},
  page: [] as unknown[],
  listResult: {} as unknown,
  queueResult: undefined as unknown,
  olderPage: undefined as unknown,
  reanchoredPage: undefined as unknown,
  nextCursor: null as string | null,
  listArgs: [] as Array<Record<string, unknown>>,
  detail: null as unknown,
  lastSeen: [] as Array<{ sessionId: string; lastSeenAt: number }>,
  desktop: true,
  detailProps: [] as DetailProps[],
  // Stable like Convex: an unchanged subscription returns the same object between renders.
  transcript: { results: [], status: "Exhausted", loadMore: () => {} },
  empty: [] as unknown[],
}));
vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ getToken: async () => "test-token" }),
}));
vi.mock("@/platform/navigation", () => ({
  useSearchParams: () => mocks.search,
  usePageSearchParams: () => mocks.search,
  // The router has taken no navigation beyond the URL the test renders.
  useRouter: () => ({ replace: mocks.replace, latestLocation: () => ({ pathname: "/admin/chats", search: mocks.latestSearch ?? mocks.search.toString() }) }),
  useNavigationStayed: () => undefined,
}));
vi.mock("convex/react", () => ({
  useMutation: () => mocks.mutation,
  useAction: () => mocks.action,
  useConvex: () => mocks.convex,
  useQuery: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(reference);
    if (name === "messaging/adminChat:listSessions") {
      mocks.listArgs.push(args as Record<string, unknown>);
      return mocks.listResult;
    }
    if (name === "messaging/adminChat:getSessionDetail") return mocks.detail;
    return mocks.empty;
  },
  useQueries: (requests: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: { paginationOpts: { cursor: string | null } } }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => {
      if (getFunctionName(query) === "messaging/adminChat:queueCounts") return [key, mocks.queueResult];
      if (getFunctionName(query) === "messaging/adminChat:getSessionDetail") return [key, mocks.detail];
      if (getFunctionName(query) === "messaging/adminChat:lastSeen") return [key, mocks.lastSeen];
      mocks.listArgs.push(args);
      const { cursor } = args.paginationOpts;
      const result = cursor === "after-live-movement" ? mocks.reanchoredPage : cursor ? mocks.olderPage : mocks.listResult;
      return [key, result];
    })),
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
  AdminSessionDetail: (props: DetailProps) => {
    mocks.detailProps.push(props);
    return createElement(
      "div",
      { "data-selected": props.selectedSession?._id ?? "none", "data-compact": String(Boolean(props.compact)) },
      props.actions,
      props.replyAction,
      props.followUp,
      createElement(
        "button",
        { type: "button", disabled: props.replyPending, onClick: () => void props.onSendReply() },
        "Send",
      ),
    );
  },
}));
import { ChatsView } from "@/components/admin/ChatsView";

let root: Root;
function session(id: string, status: AdminSession["adminStatus"] = "open"): AdminSession {
  return {
    _id: id as AdminSession["_id"],
    channel: "web",
    createdAt: 1,
    isActive: false,
    adminStatus: status,
    needsReply: true,
  };
}
async function render() {
  mocks.listResult = {
    sessions: mocks.page,
    isDone: !mocks.nextCursor,
    continueCursor: mocks.nextCursor,
  };
  await act(async () => {
    root.render(createElement(ChatsView));
  });
}
// The ⋯ menu (base-ui) opens on a full pointer sequence and lists its actions as menu items.
async function press(el: Element) {
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  });
}
async function openMenu() {
  await press(document.querySelector('[aria-label="More chat actions"]')!);
}
async function click(label: string) {
  const button = [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find((candidate) => candidate.textContent?.trim() === label);
  expect(button).toBeDefined();
  if (button!.getAttribute("role") === "menuitem") await press(button!);
  else await act(async () => { button!.click(); });
}
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function latestDetail() {
  return mocks.detailProps.at(-1)!;
}
function buttonByText(label: string) {
  return [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label)!;
}
function replyResponse(channel = "web") {
  return { ok: true, json: async () => ({ channel }) } as Response;
}
function sentSessionId(call: unknown[]) {
  return (JSON.parse((call[1] as RequestInit).body as string) as { sessionId: string }).sessionId;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: mocks.desktop,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  mocks.search = new URLSearchParams("view=all&session=session-a");
  mocks.latestSearch = null;
  mocks.nextCursor = null;
  mocks.queueResult = undefined;
  mocks.olderPage = undefined;
  mocks.reanchoredPage = undefined;
  mocks.page = [session("session-a"), session("session-b")];
  mocks.detail = {
    session: session("session-a"),
    replyWindow: { applies: false },
  };
  mocks.desktop = true;
  mocks.detailProps = [];
  mocks.listArgs = [];
  vi.clearAllMocks();
  mocks.mutation.mockResolvedValue(undefined);
  const node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("inbox navigation", () => {
  it("keeps the selected transcript and unnumbered queue tabs when the count fails", async () => {
    mocks.queueResult = new Error("Count unavailable");
    await render();
    expect(latestDetail().selectedSession?._id).toBe("session-a");
    const tabLabels = [...document.querySelectorAll('[role="tab"]')].map(tab => tab.textContent?.trim());
    expect(tabLabels).toContain("Needs you");
    expect(tabLabels).toContain("In progress");
  });

  it("keeps a newly requested queue when search debounce fires before the URL commits", async () => {
    vi.useFakeTimers();
    try {
      mocks.search = new URLSearchParams("session=session-a");
      await render();
      const input = document.querySelector<HTMLInputElement>("#admin-chat-search")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "villa");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await click("Done");
      // replace has been requested, but useSearchParams still has the original Waiting URL.
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      const destination = new URL(mocks.replace.mock.calls.at(-1)![0], "https://example.test");
      expect(destination.searchParams.get("state")).toBe("done");
      expect(destination.searchParams.get("view")).toBe("all");
      expect(destination.searchParams.get("q")).toBe("villa");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not restore cleared filters while their URL update is pending", async () => {
    vi.useFakeTimers();
    try {
      mocks.search = new URLSearchParams("view=all&q=villa&channel=line&from=2026-10-01T00:00");
      mocks.page = [];
      mocks.detail = null;
      await render();
      await click("Clear search and filters");
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      const destination = new URL(mocks.replace.mock.calls.at(-1)![0], "https://example.test");
      for (const key of ["q", "channel", "from", "to"]) expect(destination.searchParams.has(key)).toBe(false);
      expect(destination.searchParams.get("view")).toBe("in_progress");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([true, false])("keeps the transcript visible after automatic Done without changing queues (desktop: %s)", async desktop => {
    mocks.desktop = desktop;
    mocks.search = new URLSearchParams("view=needs_reply&session=session-a");
    mocks.page = [{ ...session("session-a"), inboxState: "needs_staff" }];
    const pending = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => pending.promise));
    await render();
    await act(async () => { latestDetail().onReplyDraftChange("Thanks for waiting."); });
    let sending!: Promise<void>;
    await act(async () => { sending = latestDetail().onSendReply(); });
    mocks.page = [];
    mocks.detail = { session: { ...session("session-a", "resolved"), inboxState: "done", resolutionSource: "staff", needsReply: false }, replyWindow: { applies: false } };
    await render();
    expect(document.querySelector('[data-selected="session-a"]')).not.toBeNull();
    mocks.replace.mockClear();
    await act(async () => { pending.resolve(replyResponse()); await sending; });
    expect(latestDetail().replyPending).toBe(false);
    expect(document.querySelector('[data-selected="session-a"]')).not.toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(buttonByText("Undo")).toBeDefined();
    await click("Undo");
    expect(mocks.replace.mock.calls.at(-1)?.[0]).toContain("view=in_progress");
  });

  it.each(["done", "resolved", "archived"])("uses all activity for old %s URLs without view", async (state) => {
    mocks.search = new URLSearchParams(`state=${state}&session=session-a`);
    const selectedStatus = state === "archived" ? "archived" : "resolved";
    mocks.page = [{ ...session("session-a", selectedStatus), needsReply: false }];
    mocks.detail = { session: mocks.page[0], replyWindow: { applies: false } };
    await render();
    expect(mocks.listArgs.at(-1)).toMatchObject({ status: "all", adminStatus: state });
    expect(document.querySelector('[data-selected="session-a"]')).not.toBeNull();
  });

  it("keeps Waiting after the initially selected guest becomes answered", async () => {
    mocks.search = new URLSearchParams("session=session-a");
    await render();
    mocks.replace.mockClear();
    mocks.page = [session("session-b")];
    mocks.detail = { session: { ...session("session-a"), needsReply: false }, replyWindow: { applies: false } };
    await render();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(document.querySelector('[data-selected="session-a"]')).toBeNull();
  });

  it("does not treat a later in-app Waiting selection as an incoming deep link", async () => {
    mocks.search = new URLSearchParams("");
    mocks.page = [];
    mocks.detail = null;
    await render();
    mocks.search = new URLSearchParams("session=session-a");
    mocks.page = [session("session-a"), session("session-b")];
    mocks.detail = { session: session("session-a"), replyWindow: { applies: false } };
    await render();
    mocks.replace.mockClear();
    mocks.page = [session("session-b")];
    mocks.detail = { session: { ...session("session-a"), needsReply: false }, replyWindow: { applies: false } };
    await render();
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(document.querySelector('[data-selected="session-a"]')).toBeNull();
  });

  it.each([true, false])("No reply needed in the header opens the next chat (desktop: %s)", async (desktop) => {
    mocks.desktop = desktop;
    mocks.detail = { session: { ...session("session-a"), latestGuestMessageId: "guest-a" }, replyWindow: { applies: false } };
    await render();
    mocks.replace.mockClear();
    await click("No reply needed");
    expect(mocks.mutation).toHaveBeenCalledWith({ sessionId: "session-a", status: "resolved", expectedGuestMessageId: "guest-a" });
    const destination = mocks.replace.mock.calls.at(-1)?.[0] as string;
    expect(destination).toContain("session=session-b");
    expect(destination).not.toContain("session=session-a");
    expect(document.querySelector('[role="status"]')?.textContent).toContain("No reply needed");
  });

  it("leaves a link to another chat alone when No reply needed finishes after the router took it", async () => {
    const pending = deferred();
    mocks.mutation.mockImplementation((args?: { status?: string }) => (args?.status === "resolved" ? pending.promise : Promise.resolve()));
    mocks.detail = { session: { ...session("session-a"), latestGuestMessageId: "guest-a" }, replyWindow: { applies: false } };
    await render();
    mocks.replace.mockClear();
    await click("No reply needed");
    // A link to chat C has started navigating; Chats still shows A.
    mocks.latestSearch = "view=all&session=session-c";
    await act(async () => pending.resolve());
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("shows follow-up save errors inside the open dialog and keeps the task", async () => {
    await render();
    await openMenu();
    await click("Add follow-up");
    const input = document.querySelector<HTMLInputElement>('input[id="follow-up-session-a"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Check housekeeping");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    mocks.mutation.mockRejectedValueOnce(new Error("Connection lost. Try again."));
    await act(async () => {
      input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Connection lost. Try again.");
    expect(input.value).toBe("Check housekeeping");
  });

  it("wires direct follow-up actions to the selected conversation and resets the editor on navigation", async () => {
    mocks.page = [{ ...session("session-a"), staffTask: "Follow up A" }, { ...session("session-b"), staffTask: "Follow up B" }];
    mocks.detail = { session: { ...session("session-a"), staffTask: "Follow up A" }, replyWindow: { applies: false } };
    await render();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Edit follow-up"]')!.click());
    const input = document.getElementById("follow-up-session-a") as HTMLInputElement;
    expect(input.value).toBe("Follow up A");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Unsaved A");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    mocks.search = new URLSearchParams("view=all&session=session-b");
    mocks.detail = { session: { ...session("session-b"), staffTask: "Follow up B" }, replyWindow: { applies: false } };
    await render();
    expect(document.getElementById("follow-up-session-a")).toBeNull();
    expect(mocks.mutation).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Edit follow-up"]')!.click());
    const current = document.getElementById("follow-up-session-b") as HTMLInputElement;
    expect(current.value).toBe("Follow up B");
    mocks.replace.mockClear();
    await act(async () => current.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(mocks.mutation).toHaveBeenCalledExactlyOnceWith({ sessionId: "session-b", task: "Follow up B", dueAt: null, expectedRevision: 0 });
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("queries only the debounced search", async () => {
    vi.useFakeTimers();
    try {
      await render();
      const input = document.querySelector<HTMLInputElement>("#admin-chat-search")!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      for (const value of ["a", "ab", "abc"]) {
        await act(async () => {
          setValue.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }
      expect(mocks.listArgs.every((args) => args.searchQuery === undefined)).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(299);
      });
      expect(mocks.replace).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(mocks.replace).toHaveBeenCalledTimes(1);
      const destination = mocks.replace.mock.calls[0][0] as string;
      expect(destination).toContain("q=abc");
      mocks.search = new URLSearchParams(destination.split("?")[1]);
      mocks.page = [];
      mocks.detail = null;
      await render();
      expect(mocks.listArgs.at(-1)).toMatchObject({ searchQuery: "abc" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens an explicitly selected Waiting conversation even when the current page has no matches", async () => {
    mocks.search = new URLSearchParams("session=session-a");
    mocks.page = [];
    await render();
    expect(document.querySelector('[data-selected="session-a"]')).not.toBeNull();
  });

  it.each(["open", "resolved", "archived"] as const)(
    "opens unqualified staff links for %s conversations",
    async (status) => {
      mocks.search = new URLSearchParams("session=session-a");
      mocks.page = [];
      mocks.detail = {
        session: { ...session("session-a", status), needsReply: false },
        replyWindow: { applies: false },
      };
      await render();
      expect(document.querySelector('[data-selected="session-a"]')).not.toBeNull();
      const destination = mocks.replace.mock.calls.at(-1)?.[0] as string;
      expect(destination).toContain("view=all");
      expect(destination).toContain("session=session-a");
      expect(destination.includes("state=done")).toBe(status !== "open");
    },
  );

  it("opens a processing lifecycle deep link in the In progress queue", async () => {
    mocks.search = new URLSearchParams("session=session-a");
    mocks.page = [];
    mocks.detail = {
      session: { ...session("session-a"), needsReply: false, inboxState: "processing" },
      replyWindow: { applies: false },
    };
    await render();
    expect(document.querySelector('[data-selected="session-a"]')).not.toBeNull();
    expect(mocks.replace.mock.calls.at(-1)?.[0]).toContain("view=in_progress");
  });

  it("keeps an explicitly filtered Waiting view scoped to unanswered conversations", async () => {
    mocks.search = new URLSearchParams("view=needs_reply&session=session-a");
    mocks.page = [];
    mocks.detail = {
      session: { ...session("session-a"), needsReply: false },
      replyWindow: { applies: false },
    };
    await render();
    expect(document.querySelector('[data-selected="none"]')).not.toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each(["selection", "queue"])("ignores late status navigation after a newer %s", async (navigation) => {
    const pending = deferred();
    mocks.mutation.mockReturnValueOnce(pending.promise);
    await render();
    await openMenu();
    await click("Archive chat");
    mocks.search = new URLSearchParams(
      navigation === "selection" ? "view=all&session=session-b" : "view=all&state=done",
    );
    mocks.detail = {
      session: session("session-b"),
      replyWindow: { applies: false },
    };
    if (navigation === "queue") mocks.page = [];
    await render();
    mocks.replace.mockClear();
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it.each([true, false])("advances after archiving from Done (desktop: %s)", async (desktop) => {
    mocks.desktop = desktop;
    mocks.search = new URLSearchParams("view=all&state=done&session=session-a");
    mocks.page = [session("session-a", "resolved"), session("session-b", "resolved")];
    mocks.detail = {
      session: session("session-a", "resolved"),
      replyWindow: { applies: false },
    };
    await render();
    await openMenu();
    await click("Archive chat");
    const destination = mocks.replace.mock.calls.at(-1)?.[0] as string;
    expect(destination).toContain("state=done");
    expect(destination.includes("session=session-b")).toBe(desktop);
    expect(destination).not.toContain("session=session-a");
  });
});

describe("inbox replies", () => {
  async function type(value: string) {
    await act(async () => {
      latestDetail().onReplyDraftChange(value);
    });
  }

  it("keeps each conversation's reply independent without moving either transcript", async () => {
    const replies = [deferred<Response>(), deferred<Response>()];
    const fetchMock = vi.fn().mockReturnValueOnce(replies[0].promise).mockReturnValueOnce(replies[1].promise);
    vi.stubGlobal("fetch", fetchMock);
    mocks.search = new URLSearchParams("view=needs_reply&session=session-a");
    await render();
    await type("Hello A");
    await click("Send");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(buttonByText("Send").disabled).toBe(true);

    // Staff move on to B while A is still sending.
    mocks.search = new URLSearchParams("view=needs_reply&session=session-b");
    await render();
    expect(latestDetail().selectedSession?._id).toBe("session-b");
    expect(latestDetail().replyDraft).toBe("");
    expect(buttonByText("Send").disabled).toBe(false);
    await type("Hello B");
    await click("Send");
    expect(fetchMock.mock.calls.map(sentSessionId)).toEqual(["session-a", "session-b"]);

    // A finishing must neither navigate away from B nor end B's pending state.
    mocks.replace.mockClear();
    await act(async () => {
      replies[0].resolve(replyResponse());
    });
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(buttonByText("Send").disabled).toBe(true);

    await act(async () => {
      replies[1].resolve(replyResponse("line"));
    });
    expect(buttonByText("Send").disabled).toBe(false);
    expect(latestDetail().replyStatus).toBe("Reply accepted by LINE. Delivery is not confirmed.");
    // Completion leaves the responder on the same conversation.
    expect(mocks.replace).not.toHaveBeenCalled();

    // A kept its own result.
    mocks.search = new URLSearchParams("view=needs_reply&session=session-a");
    await render();
    expect(latestDetail().replyStatus).toBe("Reply sent");
    expect(latestDetail().replyDraft).toBe("");
  });

  it("sends a double-submitted reply once", async () => {
    const reply = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(reply.promise);
    vi.stubGlobal("fetch", fetchMock);
    await render();
    await type("Hello");
    // Both clicks land before React re-renders the disabled button.
    await act(async () => {
      buttonByText("Send").click();
      buttonByText("Send").click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      reply.resolve(replyResponse());
    });
  });
});

describe("inbox detail panes", () => {
  it.each([true, false])("mounts exactly one conversation detail (desktop: %s)", async (desktop) => {
    mocks.desktop = desktop;
    await render();
    const details = document.querySelectorAll("[data-selected]");
    expect(details).toHaveLength(1);
    expect(details[0].getAttribute("data-selected")).toBe("session-a");
    expect(details[0].getAttribute("data-compact")).toBe(String(!desktop));
  });
});

describe("settling guest messages", () => {
  function waitingSession(id: string) {
    return {
      ...session(id),
      latestMessage: {
        _id: `${id}-message` as import("convex/_generated/dataModel").Id<"messages">,
        role: "user" as const,
        content: `Question from ${id}`,
        timestamp: 1,
      },
    };
  }
  function settleButtons() {
    return [...document.querySelectorAll<HTMLButtonElement>('[aria-label^="No reply needed for"]')];
  }

  it("keeps a second settle pending when the first finishes", async () => {
    const settles = [deferred(), deferred()];
    mocks.mutation.mockReturnValueOnce(settles[0].promise).mockReturnValueOnce(settles[1].promise);
    mocks.page = [waitingSession("session-a"), waitingSession("session-b")];
    await render();
    await act(async () => {
      settleButtons()[0].click();
    });
    await act(async () => {
      settleButtons()[1].click();
    });
    expect(settleButtons().map((button) => button.disabled)).toEqual([true, true]);

    await act(async () => {
      settles[0].resolve();
    });
    expect(settleButtons().map((button) => button.disabled)).toEqual([false, true]);

    await act(async () => {
      settles[1].resolve();
    });
    expect(settleButtons().map((button) => button.disabled)).toEqual([false, false]);
  });

  it("ignores e for a message that is already being settled", async () => {
    const settle = deferred();
    mocks.mutation.mockReturnValueOnce(settle.promise);
    mocks.search = new URLSearchParams("view=needs_reply&session=session-a");
    mocks.page = [waitingSession("session-a"), waitingSession("session-b")];
    await render();
    await act(async () => {
      settleButtons()[0].click();
    });
    expect(mocks.mutation).toHaveBeenCalledTimes(1);
    mocks.replace.mockClear();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "e" }));
    });
    // Neither a second settle nor the move to the next chat.
    expect(mocks.mutation).toHaveBeenCalledTimes(1);
    expect(mocks.replace).not.toHaveBeenCalled();
    await act(async () => {
      settle.resolve();
    });
  });
});

describe("inbox defaults and list rows", () => {
  const NOW = Date.UTC(2026, 10, 16, 12, 0, 0);
  const minutesAgo = (minutes: number) => NOW - minutes * 60_000;
  const rowText = (id: string) => document.querySelector(`[data-session-id="${id}"]`)?.textContent ?? "";

  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens on open chats that need a reply and hides empty chats", async () => {
    mocks.search = new URLSearchParams("");
    await render();
    expect(mocks.listArgs.at(-1)).toMatchObject({ status: "needs_reply", adminStatus: "open", empty: "non_empty" });
    expect(document.querySelector('[aria-label="Filters"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Clear empty filter"]')).toBeNull();
  });

  it("offers Not empty / Empty under Message status, plus latest-message date bounds", async () => {
    await render();
    await press(document.querySelector('[aria-label="Filters"]')!);
    const group = document.querySelector('[aria-labelledby="admin-chat-empty-filter"]')!;
    expect(document.getElementById("admin-chat-empty-filter")?.textContent).toBe("Message status");
    expect([...group.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Not empty", "Empty"]);
    const labels = [...document.querySelectorAll("label")].map((label) => label.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(["Latest message start", "Latest message end"]));
  });

  it("shows an Empty filter as a removable badge that restores the default", async () => {
    mocks.search = new URLSearchParams("empty=empty");
    await render();
    expect(mocks.listArgs.at(-1)).toMatchObject({ empty: "empty" });
    expect(document.querySelector('[aria-label="Filters 1 active"]')).not.toBeNull();
    mocks.replace.mockClear();
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Clear empty filter"]')!.click();
    });
    expect(mocks.replace.mock.calls.at(-1)?.[0]).toBe("/admin/chats");
  });

  it("times each row from its latest message, never from when the guest was last seen", async () => {
    mocks.search = new URLSearchParams("view=all");
    mocks.page = [
      { ...session("waiting"), latestMessageAt: minutesAgo(5), lastSeenAt: minutesAgo(1) },
      { ...session("answered"), needsReply: false, latestMessageAt: minutesAgo(3 * 60), lastSeenAt: minutesAgo(1) },
      { ...session("silent"), needsReply: false, lastSeenAt: minutesAgo(1) },
    ];
    await render();
    expect(rowText("waiting")).toContain("Waiting 5m");
    expect(rowText("waiting")).not.toContain("ago");
    expect(rowText("answered")).toContain("3h ago");
    expect(rowText("silent")).toContain("Unknown");
    expect(rowText("silent")).not.toContain("1m ago");
  });

  it("shows a guest online from their own small row, while the list and the chat stay as they were read", async () => {
    mocks.page = [{ ...session("session-a"), lastOpenedAt: minutesAgo(40), lastSeenAt: minutesAgo(30) }];
    mocks.detail = { session: mocks.page[0], messages: [] };
    await render();
    expect(latestDetail().selectedSession).toMatchObject({ isActive: false, lastSeenAt: minutesAgo(30) });
    mocks.lastSeen = [{ sessionId: "session-a", lastSeenAt: Date.now() }];
    await render();
    mocks.lastSeen = [];
    expect(latestDetail().selectedSession?.isActive).toBe(true);
  });
});

it("appends older chats without navigating, losing the draft, or restarting the selected detail", async () => {
  mocks.nextCursor = "older";
  await render();
  await act(async () => latestDetail().onReplyDraftChange("Keep this exact draft\nSecond line"));
  mocks.replace.mockClear();
  await click("Load older chats");
  expect(latestDetail().selectedSession?._id).toBe("session-a");
  expect(latestDetail().replyDraft).toBe("Keep this exact draft\nSecond line");
  expect(buttonByText("Loading older chats…").disabled).toBe(true);
  mocks.olderPage = { sessions: [session("session-b"), session("session-c")], isDone: true, continueCursor: null };
  await render();
  expect(document.querySelectorAll("[data-session-id]")).toHaveLength(3);
  expect(latestDetail().selectedSession?._id).toBe("session-a");
  expect(latestDetail().replyDraft).toBe("Keep this exact draft\nSecond line");
  expect(mocks.replace).not.toHaveBeenCalled();
  mocks.search = new URLSearchParams("view=needs_reply&state=open&session=session-a");
  await render();
  expect(document.querySelectorAll("[data-session-id]")).toHaveLength(2);
});

it("retries a failed older page and follows a moved boundary without resetting the composer", async () => {
  mocks.page = [session("session-a"), session("session-b")];
  mocks.nextCursor = "older";
  await render();
  await act(async () => latestDetail().onReplyDraftChange("Keep this draft"));
  mocks.olderPage = new Error("Older page unavailable");
  await click("Load older chats");
  expect(document.body.textContent).toContain("Couldn’t load older chats.");
  expect(latestDetail().replyDraft).toBe("Keep this draft");

  mocks.olderPage = { sessions: [session("session-c"), session("session-d")], isDone: true, continueCursor: null };
  await click("Retry older chats");
  expect(mocks.listArgs).toContainEqual(expect.objectContaining({ retryKey: expect.any(String) }));
  expect(document.querySelectorAll("[data-session-id]")).toHaveLength(4);

  mocks.page = [session("session-c"), session("session-a")];
  mocks.nextCursor = "after-live-movement";
  mocks.reanchoredPage = { sessions: [session("session-b"), session("session-d")], isDone: true, continueCursor: null };
  await render();
  expect(mocks.listArgs).toContainEqual(expect.objectContaining({ paginationOpts: { cursor: "after-live-movement", numItems: 10 } }));
  expect(Array.from(document.querySelectorAll("[data-session-id]"), row => row.getAttribute("data-session-id"))).toEqual([
    "session-c", "session-a", "session-b", "session-d",
  ]);
  expect(latestDetail().replyDraft).toBe("Keep this draft");
});

it("preserves the draft when a confirmed list settlement fails", async () => {
  const current = {
    ...session("session-a"),
    latestGuestMessageId: "message-a" as NonNullable<AdminSession["latestGuestMessageId"]>,
  };
  mocks.page = [current];
  mocks.detail = { session: current, replyWindow: { applies: false } };
  await render();
  await act(async () => latestDetail().onReplyDraftChange("Keep if settlement fails"));
  mocks.mutation.mockRejectedValueOnce(new Error("The chat changed"));
  const settle = document.querySelector<HTMLButtonElement>('[aria-label^="No reply needed for"]')!;
  await act(async () => settle.click());
  expect(mocks.mutation).toHaveBeenCalledExactlyOnceWith({ sessionId: "session-a", messageId: "message-a", expectedAssignedEmail: null });
  expect(latestDetail().replyDraft).toBe("Keep if settlement fails");
});
