// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { useAdminReplyComposer, type AdminReplyComposer } from "@/components/admin/useAdminReplyComposer";

const auth = vi.hoisted(() => ({ token: "test-token" as string | null, userId: "user_0" }));
vi.mock("@clerk/tanstack-react-start", () => ({
  useAuth: () => ({ getToken: async () => auth.token, userId: auth.userId }),
}));
// Drafts live in one store for the tab, so each test signs in as a new staff member.
let run = 0;

const A = "session-a" as Id<"conversations">;
const B = "session-b" as Id<"conversations">;
let root: Root;
let composer: AdminReplyComposer;

type Thread = Parameters<typeof useAdminReplyComposer>[2];
function Harness({ sessionId, replyToMessageId, thread }: {
  sessionId: Id<"conversations"> | null;
  replyToMessageId?: Id<"messages">;
  thread?: Thread;
}) {
  const current = useAdminReplyComposer(sessionId, replyToMessageId, thread);
  useEffect(() => {
    composer = current;
  });
  return null;
}
async function render(sessionId: Id<"conversations"> | null, replyToMessageId?: Id<"messages">, thread?: Thread) {
  await act(async () => {
    root.render(createElement(ConfirmProvider, null, createElement(Harness, { sessionId, replyToMessageId, thread })));
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function response(ok: boolean, body: { channel?: string; error?: string }) {
  return { ok, json: async () => body } as Response;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  auth.token = "test-token";
  auth.userId = `user_${++run}`;
  sessionStorage.clear();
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

describe("useAdminReplyComposer", () => {
  it("preserves an older draft and requires review when a new guest message arrives", async () => {
    const first = "guest-first" as Id<"messages">;
    const next = "guest-next" as Id<"messages">;
    const fetchMock = vi.fn().mockResolvedValue(response(true, { channel: "web" }));
    vi.stubGlobal("fetch", fetchMock);
    await render(A, first);
    await act(async () => composer.setDraft("Check-in is at 3 PM."));
    await render(B, "guest-b" as Id<"messages">);
    await render(A, next);
    await act(async () => composer.send());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(composer).toMatchObject({
      draft: "Check-in is at 3 PM.",
      pending: false,
      error: "A new guest message arrived. Read it and edit your draft before sending.",
    });
    await act(async () => composer.setDraft("Check-in is at 3 PM. Checkout is at 11 AM."));
    await act(async () => composer.send());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ replyToMessageId: next });
    expect(composer.draft).toBe("");
  });

  it("keeps the stale-draft check for a draft restored after a reload", async () => {
    const first = "guest-first" as Id<"messages">;
    const next = "guest-next" as Id<"messages">;
    const fetchMock = vi.fn().mockResolvedValue(response(true, { channel: "web" }));
    vi.stubGlobal("fetch", fetchMock);
    const reload = async (latestGuestMessage: Id<"messages">) => {
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      await render(A, latestGuestMessage);
    };
    await render(A, first);
    await act(async () => composer.setDraft("Check-in is at 3 PM."));
    // A newer guest message arrived meanwhile: the restored draft needs a review first.
    await reload(next);
    expect(composer.draft).toBe("Check-in is at 3 PM.");
    await act(async () => composer.send());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(composer.error).toBe("A new guest message arrived. Read it and edit your draft before sending.");
    // Still the latest guest message: the restored draft answers it.
    await reload(first);
    await act(async () => composer.send());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ content: "Check-in is at 3 PM.", replyToMessageId: first });
    expect(composer.draft).toBe("");
  });

  it("keeps newer drafts in both chats when a reply finishes after Chats was left and opened again", async () => {
    const first = "guest-first" as Id<"messages">;
    const guestB = "guest-b" as Id<"messages">;
    const reply = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(reply.promise));
    await render(A, first);
    await act(async () => composer.setDraft("Yes."));
    let sending!: Promise<void>;
    await act(async () => { sending = composer.send(); });
    // Staff leave Chats while it sends, come back (a new composer) and type in two chats.
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render(B, guestB);
    await act(async () => composer.setDraft("Your table is booked."));
    await render(A, first);
    expect(composer.pending).toBe(true);
    await act(async () => composer.setDraft("Yes. See you at 3 PM."));
    await act(async () => {
      reply.resolve(response(true, { channel: "web" }));
      await sending;
    });
    expect(composer).toMatchObject({ draft: "Yes. See you at 3 PM.", pending: false, status: "Reply sent" });
    await render(B, guestB);
    expect(composer.draft).toBe("Your table is booked.");
    expect(JSON.parse(sessionStorage.getItem(`admin-reply-drafts:v1:${auth.userId}`)!)).toMatchObject({
      [A]: { draft: "Yes. See you at 3 PM." },
      [B]: { draft: "Your table is booked." },
    });
  });

  it("keeps a draft for a newer guest turn when an earlier identical reply finishes", async () => {
    const first = "guest-first" as Id<"messages">;
    const next = "guest-next" as Id<"messages">;
    const reply = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(reply.promise);
    vi.stubGlobal("fetch", fetchMock);
    await render(A, first);
    await act(async () => composer.setDraft("Yes."));
    let sending!: Promise<void>;
    await act(async () => { sending = composer.send(); });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ replyToMessageId: first });
    await render(A, next);
    await act(async () => composer.setDraft("Yes."));
    await act(async () => {
      reply.resolve(response(true, { channel: "web" }));
      await sending;
    });
    expect(composer).toMatchObject({ draft: "Yes.", pending: false });
  });

  it("posts the trimmed draft with the Clerk token and reports channel feedback", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(true, { channel: "whatsapp" }));
    vi.stubGlobal("fetch", fetchMock);
    const onSent = vi.fn();
    await render(A);
    await act(async () => composer.setDraft("  Hello  "));
    await act(async () => composer.send(onSent));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/chat/reply");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-token");
    expect(JSON.parse(init.body as string)).toMatchObject({ sessionId: A, content: "Hello" });
    expect(composer).toMatchObject({
      draft: "",
      pending: false,
      error: null,
      status: "Reply accepted by WhatsApp. Delivery is not confirmed.",
    });
    expect(onSent).toHaveBeenCalledWith(A);
  });

  it("keeps the draft and skips the completion callback when sending fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(false, { error: "Reply window closed" })));
    const onSent = vi.fn();
    await render(A);
    await act(async () => composer.setDraft("Hello"));
    await act(async () => composer.send(onSent));
    expect(composer).toMatchObject({ draft: "Hello", pending: false, error: "Reply window closed", status: null });
    expect(onSent).not.toHaveBeenCalled();

    // A retry clears the old error while it is in flight.
    const retry = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(retry.promise));
    let sending!: Promise<void>;
    await act(async () => {
      sending = composer.send();
    });
    expect(composer).toMatchObject({ pending: true, error: null });
    await act(async () => {
      retry.resolve(response(true, { channel: "web" }));
      await sending;
    });
    expect(composer).toMatchObject({ draft: "", status: "Reply sent" });
  });

  it("reports an expired sign-in without calling the reply endpoint", async () => {
    auth.token = null;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await render(A);
    await act(async () => composer.setDraft("Hello"));
    await act(async () => composer.send());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(composer).toMatchObject({ draft: "Hello", error: "Admin sign-in has expired. Sign in again." });
  });

  it("keeps a draft edited while the reply was in flight", async () => {
    const reply = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(reply.promise));
    await render(A);
    await act(async () => composer.setDraft("First"));
    let sending!: Promise<void>;
    await act(async () => {
      sending = composer.send();
    });
    await act(async () => composer.setDraft("Follow-up"));
    await act(async () => {
      reply.resolve(response(true, { channel: "web" }));
      await sending;
    });
    expect(composer).toMatchObject({ draft: "Follow-up", status: "Reply sent", pending: false });
  });

  it("empties the box at once for the next reply, which waits until the first is settled", async () => {
    const reply = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(reply.promise);
    vi.stubGlobal("fetch", fetchMock);
    const guest = "guest-first" as Id<"messages">;
    await render(A, guest);
    await act(async () => composer.setDraft("Yes, we do."));
    let sending!: Promise<void>;
    await act(async () => { sending = composer.send(undefined, guest); });
    expect(composer).toMatchObject({ draft: "", pending: true, status: null, sending: { content: "Yes, we do.", after: guest } });
    expect(composer.hasDraft(A)).toBe(false);
    await act(async () => composer.setDraft("Shall I book it?"));
    // The server takes one staff reply per chat at a time.
    await act(async () => composer.send());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      reply.resolve(response(true, { channel: "web" }));
      await sending;
    });
    expect(composer).toMatchObject({ draft: "Shall I book it?", pending: false, sending: null });
  });

  it("puts a reply that was not sent above what staff typed meanwhile, as a new message", async () => {
    const reply = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValueOnce(reply.promise).mockResolvedValue(response(true, { channel: "line" }));
    vi.stubGlobal("fetch", fetchMock);
    await render(A);
    await act(async () => composer.setDraft("Yes, we do."));
    let sending!: Promise<void>;
    await act(async () => { sending = composer.send(); });
    await act(async () => composer.setDraft("Shall I book it?"));
    await act(async () => {
      reply.resolve(response(false, { error: "Reply window closed" }));
      await sending;
    });
    expect(composer).toMatchObject({ draft: "Yes, we do.\nShall I book it?", pending: false, sending: null, error: "Reply window closed" });
    await act(async () => composer.send());
    const [first, second] = fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string) as { requestId: string; content: string });
    expect(second.content).toBe("Yes, we do.\nShall I book it?");
    expect(second.requestId).not.toBe(first.requestId);
  });

  it("brings an unconfirmed reply back after a reload, under the request id that cannot send it twice", async () => {
    const fetchMock = vi.fn().mockReturnValue(new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    await render(A);
    await act(async () => composer.setDraft("Yes, we do."));
    await act(async () => { void composer.send(); });
    const { requestId } = JSON.parse(fetchMock.mock.calls[0][1].body as string) as { requestId: string };
    expect(JSON.parse(sessionStorage.getItem(`admin-reply-drafts:v1:${auth.userId}`)!)).toEqual({ [A]: { draft: "Yes, we do.", requestId } });
  });

  it("sends once when the same session submits twice before React commits", async () => {
    const reply = deferred<Response>();
    const fetchMock = vi.fn().mockReturnValue(reply.promise);
    vi.stubGlobal("fetch", fetchMock);
    await render(A);
    await act(async () => composer.setDraft("Hello"));
    const { send } = composer;
    let sends!: Promise<unknown>;
    await act(async () => {
      sends = Promise.all([send(), send()]);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      reply.resolve(response(true, { channel: "web" }));
      await sends;
    });
  });

  it("lets different sessions send independently", async () => {
    const replies = { [A]: deferred<Response>(), [B]: deferred<Response>() };
    const fetchMock = vi.fn((_url: string, init: RequestInit) => {
      const { sessionId } = JSON.parse(init.body as string) as { sessionId: typeof A };
      return replies[sessionId].promise;
    });
    vi.stubGlobal("fetch", fetchMock);
    const onSent = vi.fn();
    await render(A);
    await act(async () => composer.setDraft("Hello A"));
    let sendingA!: Promise<void>;
    await act(async () => {
      sendingA = composer.send(onSent);
    });

    await render(B);
    expect(composer).toMatchObject({ draft: "", pending: false });
    await act(async () => composer.setDraft("Hello B"));
    let sendingB!: Promise<void>;
    await act(async () => {
      sendingB = composer.send(onSent);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      replies[B].resolve(response(true, { channel: "line" }));
      await sendingB;
    });
    expect(composer).toMatchObject({ pending: false, status: "Reply accepted by LINE. Delivery is not confirmed." });

    await render(A);
    expect(composer).toMatchObject({ pending: true, draft: "", sending: { content: "Hello A" } });
    await act(async () => {
      replies[A].resolve(response(true, { channel: "web" }));
      await sendingA;
    });
    expect(composer).toMatchObject({ pending: false, draft: "", status: "Reply sent" });
    expect(onSent.mock.calls).toEqual([[B], [A]]);
  });

  it("does nothing without a selected session", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await render(null);
    await act(async () => composer.setDraft("Hello"));
    await act(async () => composer.send());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(composer).toMatchObject({ draft: "", pending: false, error: null, status: null });
  });

  it("reuses the same requestId when retrying an unchanged draft after failure and mints a new one after editing", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new SyntaxError("bad json"); } } as unknown as Response)
      .mockResolvedValueOnce(response(false, { error: "This reply was already attempted. Check the transcript before sending again." }))
      .mockResolvedValueOnce(response(true, { channel: "instagram" }));
    vi.stubGlobal("fetch", fetchMock);
    await render(A);
    await act(async () => composer.setDraft("Your transfer is booked."));
    await act(async () => composer.send());
    expect(composer.error).toContain("Reply delivery could not be confirmed");

    // Retrying the exact same draft reuses the original requestId so the server cannot duplicate-send.
    await act(async () => composer.send());
    const firstBody = JSON.parse(fetchMock.mock.calls[0][1].body as string) as { requestId: string };
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body as string) as { requestId: string };
    expect(retryBody.requestId).toBe(firstBody.requestId);

    // Editing the draft mints a fresh requestId for the revised message.
    await act(async () => composer.setDraft("Your transfer is booked at 14:00."));
    await act(async () => composer.send());
    const editedBody = JSON.parse(fetchMock.mock.calls[2][1].body as string) as { requestId: string };
    expect(editedBody.requestId).not.toBe(firstBody.requestId);
    expect(composer).toMatchObject({ draft: "", status: "Reply accepted by Instagram. Delivery is not confirmed." });
  });

  it("asks once when a colleague replied after the draft was started, and never blocks sending", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(true, { channel: "web" }));
    vi.stubGlobal("fetch", fetchMock);
    const guest = "guest" as Id<"messages">;
    const colleague = { newestAt: 200, colleagueReply: { at: 200, name: "Nok" } };
    const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await render(A, guest, { newestAt: 100 });
    await act(async () => composer.setDraft("Yes, from 7."));
    await render(A, guest, colleague);
    await act(async () => composer.setDraft("Yes, from 7 to 10."));
    await act(async () => void composer.send());
    expect(document.body.textContent).toContain("Nok replied while you were writing");
    await act(async () => button("Keep editing").click());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(composer.draft).toBe("Yes, from 7 to 10.");
    // Asked once: the next Send goes out.
    await act(async () => composer.send());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A reply already on screen when staff started typing is not news.
    await act(async () => composer.setDraft("Anything else?"));
    await act(async () => composer.send());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Choosing Send in the question sends it.
    await act(async () => composer.setDraft("See you then."));
    await render(A, guest, { newestAt: 300, colleagueReply: { at: 300, name: "Nok" } });
    let sending!: Promise<void>;
    await act(async () => void (sending = composer.send()));
    await act(async () => button("Send reply").click());
    await act(async () => sending);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
