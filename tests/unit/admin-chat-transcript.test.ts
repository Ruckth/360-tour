import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import { AdminSessionDetail, chronologicalTranscriptMessages, replyArrived } from "@/components/admin/AdminSessionDetail";

// Non-SMS transcripts skip the optional SMS pilot subscription. The reply box's Insert menu reads
// only the saved Google review link until it opens (none saved here).
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useQuery: (query: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args !== "skip" && getFunctionName(query) === "settings/googleReviews:reviewRequestLink") return null;
    if (args !== "skip") throw new Error("Unexpected subscription in the transcript fixture");
    return undefined;
  },
}));

type DetailProps = Parameters<typeof AdminSessionDetail>[0];

const detailWith = (session: Partial<NonNullable<DetailProps["selectedSession"]>>, overrides: Partial<DetailProps> = {}): DetailProps => ({
  canLoadOlderMessages: false, loadOlderMessages: () => {}, loadingTranscript: false, loadingOlderMessages: false,
  messages: [], now: 100, selectedSession: {
    _id: "session" as NonNullable<DetailProps["selectedSession"]>["_id"], channel: "whatsapp", createdAt: 1, isActive: false, ...session,
  },
  replyDraft: "Unsent draft", onReplyDraftChange: () => {}, onSendReply: async () => {}, replyPending: false,
  replyError: "Could not send your reply", replyStatus: null, ...overrides,
});

describe("admin transcript", () => {
  it.each([false, true])("keeps failed-send, automation, owner, task and reply-window facts visible together (closed: %s)", closed => {
    const html = renderToStaticMarkup(createElement(AdminSessionDetail, detailWith({
      adminStatus: "open", needsReply: true, inboxReason: "send_failed", aiPaused: true, keepWithStaff: true,
      staffTask: "Check the late checkout", inboxSendError: "Provider unavailable",
    }, { replyWindow: { applies: true, closesAt: closed ? 99 : 60_100, lastGuestMessageAt: 1 } }))).replace(/<!--.*?-->/g, "");
    for (const fact of ["Needs you", "Reply failed", "AI paused", "Check the late checkout", "Provider unavailable", "Could not send your reply"]) {
      expect(html).toContain(fact);
    }
    // Desktop and phone each have a text badge, with no duplicate dot tooltip or sr-only label.
    expect(html.match(/Needs you/g)).toHaveLength(2);
    expect(html).toContain(closed ? "reply window has ended" : "reply window closes in");
    expect(html).not.toContain("Staff is replying");
  });

  it("does not turn a paused AI into staff activity on a completed conversation", () => {
    const html = renderToStaticMarkup(createElement(AdminSessionDetail, detailWith({
      adminStatus: "resolved", resolutionSource: "ai", aiPaused: true, keepWithStaff: false,
    }))).replace(/<!--.*?-->/g, "");
    expect(html).toContain("Done"); expect(html).toContain("AI answered");
    expect(html).toContain("AI paused"); expect(html).not.toContain("AI on");
    expect(html).not.toContain("Staff is replying");
    expect(html).not.toContain("Staff replying");
  });
  it("says below a guest's line which booking message it came after, and that we asked for their flight", () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 10, 7, 5) });
    try {
      const at = Date.UTC(2026, 10, 6, 2), line = (id: string, about?: object) => ({ _id: id, role: "user", content: "XX 123", timestamp: at + 1, about });
      const html = renderToStaticMarkup(createElement(AdminSessionDetail, detailWith({}, { messages: [
        line("stay", { message: "trip", at, asked: "flight", booking: { name: "Villa Sample", checkIn: "2026-11-13", checkOut: "2026-11-16" } }),
        line("visit", { message: "remind", at, booking: { name: "Airport transfer", start: Date.UTC(2026, 10, 8, 7) } }),
        line("gone", { message: "arrive", at, booking: null }), line("plain"),
      ] as DetailProps["messages"] }))).replace(/<!--.*?-->/g, "");
      expect(html.match(/After our message[^<]*/g)).toEqual([
        "After our message “Before they fly” (6 Nov, 09:00) for Villa Sample, 13–16 Nov 2026. We asked for their flight.",
        "After our message “Reminder” (6 Nov, 09:00) for Airport transfer, 8 Nov, 14:00.",
        "After our message “Arrival day” (6 Nov, 09:00).",
      ]);
    } finally { vi.useRealTimers(); }
  });
  it("shows a reply on its way as Sending… until the transcript has it, and keeps the box open", () => {
    const guest = { _id: "guest", role: "user", content: "Is breakfast included?", timestamp: 1 };
    const earlier = { _id: "earlier", role: "assistant", source: "admin", content: "Yes.", timestamp: 0 };
    const sendingReply = { content: "Yes.", requestId: "request", after: "guest" } as DetailProps["sendingReply"];
    const render = (messages: object[]) => renderToStaticMarkup(createElement(AdminSessionDetail, detailWith({}, {
      messages: messages as DetailProps["messages"], replyDraft: "", replyPending: true, replyError: null, sendingReply,
      replyWindow: { applies: false } as DetailProps["replyWindow"],
    }))).replace(/<!--.*?-->/g, "");
    // An older reply with the same words is not this one.
    const waiting = render([earlier, guest]);
    expect(waiting).toContain('data-testid="sending-reply"');
    expect(waiting).toContain("Sending…");
    expect(waiting.match(/<textarea[^>]*>/)?.[0]).not.toMatch(/ disabled=/);
    expect(waiting.match(/<button[^>]*type="submit"[^>]*>/)?.[0]).toMatch(/ disabled=/);
    // The saved message arrives before the send is confirmed: it takes the place of the first, never both.
    const saved = render([earlier, guest, { _id: "saved", role: "assistant", source: "admin", content: "Yes.", timestamp: 2 }]);
    expect(saved).not.toContain('data-testid="sending-reply"');
    expect(saved).not.toContain("Sending…");
  });

  it("does not take a guest's or the AI's message for the staff reply", () => {
    const reply = { content: "Yes.", requestId: "request" };
    const message = (fields: object) => [{ _id: "new", content: "Yes.", ...fields }] as unknown as Parameters<typeof replyArrived>[1];
    expect(replyArrived(reply, message({ role: "user" }))).toBe(false);
    expect(replyArrived(reply, message({ role: "assistant" }))).toBe(false);
    expect(replyArrived(reply, message({ role: "assistant", source: "admin" }))).toBe(true);
  });

  it.each([false, true])("renders the newest message beside the reply box (compact: %s)", (compact) => {
    const newestFirst = [
      { _id: "newest", role: "user", content: "Newest guest message", timestamp: 3 },
      { _id: "middle", role: "assistant", content: "Middle reply", timestamp: 2 },
      { _id: "oldest", role: "user", content: "Oldest guest message", timestamp: 1 },
    ] as DetailProps["messages"];
    const props: DetailProps = {
      canLoadOlderMessages: true,
      compact,
      loadOlderMessages: () => {},
      loadingTranscript: false,
      loadingOlderMessages: false,
      messages: chronologicalTranscriptMessages(newestFirst),
      now: 3,
      selectedSession: {
        _id: "session",
        channel: "web",
        createdAt: 1,
        isActive: false,
      } as DetailProps["selectedSession"],
      replyDraft: "",
      onReplyDraftChange: () => {},
      onSendReply: async () => {},
      replyPending: false,
      replyError: null,
      replyStatus: null,
    };

    const html = renderToStaticMarkup(createElement(AdminSessionDetail, props));
    expect(html.indexOf("Oldest guest message")).toBeLessThan(html.indexOf("Middle reply"));
    expect(html.indexOf("Middle reply")).toBeLessThan(html.indexOf("Newest guest message"));
    expect(html.indexOf("Newest guest message")).toBeLessThan(html.indexOf("Reply on Website"));
    expect(html.indexOf("Load older messages")).toBeLessThan(html.indexOf("Oldest guest message"));
  });

  it("replaces the composer with the channel window state even on a reopened chat", () => {
    const props: DetailProps = {
      canLoadOlderMessages: false,
      loadOlderMessages: () => {},
      loadingTranscript: false,
      loadingOlderMessages: false,
      messages: [],
      now: 100,
      selectedSession: {
        _id: "session",
        channel: "whatsapp",
        createdAt: 1,
        isActive: false,
        adminStatus: "open",
      } as DetailProps["selectedSession"],
      replyDraft: "An unsent draft",
      onReplyDraftChange: () => {},
      onSendReply: async () => {},
      replyPending: false,
      replyError: null,
      replyStatus: null,
      replyWindow: { applies: true, closesAt: 99, lastGuestMessageAt: 1 },
    };
    const html = renderToStaticMarkup(createElement(AdminSessionDetail, props));
    expect(html).toContain("WhatsApp reply window has ended");
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain('type="submit"');
  });

  it("does not treat offline presence as a closed reply window", () => {
    const props: DetailProps = {
      canLoadOlderMessages: false,
      loadOlderMessages: () => {},
      loadingTranscript: false,
      loadingOlderMessages: false,
      messages: [],
      now: 100,
      selectedSession: {
        _id: "session",
        channel: "web",
        createdAt: 1,
        isActive: false,
      } as DetailProps["selectedSession"],
      replyDraft: "A reply",
      onReplyDraftChange: () => {},
      onSendReply: async () => {},
      replyPending: false,
      replyError: null,
      replyStatus: null,
      replyWindow: { applies: false },
    };
    const html = renderToStaticMarkup(createElement(AdminSessionDetail, props));
    expect(html).toContain("<textarea");
    expect(html).not.toContain("reply window has ended");
    expect(html).not.toContain('disabled=""');
  });

  it("puts the guest on the left and labels AI and staff replies differently", () => {
    const props: DetailProps = {
      canLoadOlderMessages: false,
      loadOlderMessages: () => {},
      loadingTranscript: false,
      loadingOlderMessages: false,
      messages: [
        { _id: "guest", role: "user", content: "Is the pool heated?", timestamp: 1 },
        { _id: "ai", role: "assistant", content: "Yes, all year.", timestamp: 2 },
        { _id: "staff", role: "assistant", source: "admin", content: "Happy to help!", timestamp: 3 },
      ] as DetailProps["messages"],
      now: 3,
      selectedSession: {
        _id: "session",
        channel: "web",
        createdAt: 1,
        isActive: false,
      } as DetailProps["selectedSession"],
      replyDraft: "",
      onReplyDraftChange: () => {},
      onSendReply: async () => {},
      replyPending: false,
      replyError: null,
      replyStatus: null,
    };

    const html = renderToStaticMarkup(createElement(AdminSessionDetail, props));
    const bubble = (author: string) =>
      html.slice(html.indexOf(`data-author="${author}"`) - 200, html.indexOf(`data-author="${author}"`));
    expect(bubble("guest")).toContain("mr-auto");
    expect(bubble("ai")).toContain("ml-auto");
    expect(bubble("staff")).toContain("ml-auto");
    expect(html).toContain(">AI</span>");
    expect(html).toContain(">Staff</span>");
    expect(html).toContain(">Web guest</span>");
  });

  it("names who sent each desk reply and says who else is on the chat by the reply box", () => {
    const at = 60 * 60 * 1000;
    const line = (id: string, role: string, more: object = {}) => ({ _id: id, role, content: id, timestamp: at, ...more });
    const desk = (id: string, name: string, mine: boolean, sentAt = at) => line(id, "assistant", { source: "admin", staff: { name, mine }, timestamp: sentAt });
    const html = (session: Partial<NonNullable<DetailProps["selectedSession"]>>, messages: object[]) =>
      renderToStaticMarkup(createElement(AdminSessionDetail, detailWith(session, {
        now: at + 60_000, messages: messages as DetailProps["messages"], replyWindow: { applies: false } as DetailProps["replyWindow"],
      }))).replace(/<!--.*?-->/g, "");
    const shared = html({ assignedAdminEmail: "ben@example.com", assignedStaffName: "Ben" }, [
      line("question", "user"), desk("first", "Nok", false), desk("second", "Ben", false), line("phone", "assistant", { source: "staff_native" }),
    ]);
    // Two people and the channel's own app in a row: each is named, none is hidden as a repeat.
    for (const name of ["Nok", "Ben", "Staff"]) expect(shared).toMatch(new RegExp(`<span class="mb-1 block truncate[^"]*">${name}</span>`));
    expect(shared).not.toMatch(/<span class="[^"]*sr-only[^"]*">(Nok|Ben|Staff)</);
    expect(shared.match(/data-testid="who-is-answering"[^>]*>([^<]*)/)?.[1]).toBe("Assigned to Ben · Staff replied 1m ago");
    // My own replies and an old colleague reply are not news; an unassigned chat says nothing.
    const alone = html({}, [line("question", "user"), desk("old", "Nok", false, 1), desk("mine", "Me", true)]);
    expect(alone).not.toContain('data-testid="who-is-answering"');
  });
});

