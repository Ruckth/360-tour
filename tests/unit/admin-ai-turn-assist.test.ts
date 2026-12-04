import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The detail view's SMS guard reads Convex; this suite renders without a backend.
vi.mock("convex/react", async original => ({ ...await original<typeof import("convex/react")>(), useQuery: () => undefined, useMutation: () => async () => null }));
import { AiTurnAssistView, ReplyProvenanceLine, type CurrentAiTurn, type ReplyProvenance } from "@/components/admin/AiTurnAssist";
import { AdminSessionDetail } from "@/components/admin/AdminSessionDetail";

type ViewProps = Parameters<typeof AiTurnAssistView>[0];
const guestMessageId = "guest-message" as NonNullable<CurrentAiTurn>["guestMessageId"];
const fact = { factId: "fact", title: "Late check-out", scope: "global" as const, revision: 5, source: "House rules 2026" };
const render = (turn: CurrentAiTurn, overrides: Partial<ViewProps> = {}) => renderToStaticMarkup(createElement(AiTurnAssistView, {
  turn, channel: "line", emailDraft: null, canUseDraft: true, busy: false, error: null, onUse: () => {}, onDiscard: () => {}, ...overrides,
})).replace(/<!--.*?-->/g, "");

describe("staff AI turn assist", () => {
  it("labels an AI draft with its evidence and offers only use or discard", () => {
    const html = render({ guestMessageId, withheld: null, uncertain: null,
      draft: { kind: "proposal", text: "We can extend check-out to 14:00.", evidence: [fact] } });
    expect(html).toContain("AI draft · check before sending");
    expect(html).toContain("Evidence: “Late check-out”, all villas, rev 5, source: House rules 2026");
    expect(html).toContain("Never sent automatically");
    expect(html).toContain("Use draft");
    expect(html).toContain("Discard");
    expect(html).not.toContain(">Send<");
  });

  it("asks staff to add the answer to a checking draft", () => {
    const html = render({ guestMessageId, withheld: null, uncertain: null, draft: { kind: "checking", text: "Thank you for waiting.", evidence: [] } });
    expect(html).toContain("AI draft · add the answer before sending");
    expect(html).toContain("No fact used");
  });

  it("shows a withheld reply for reuse, and an uncertain send as an alert with no reuse or resend", () => {
    const withheld = render({ guestMessageId, draft: null, uncertain: null, withheld: { text: "The pool is heated.", at: Date.UTC(2026, 11, 4, 7, 2) } });
    expect(withheld).toContain("AI reply withheld");
    expect(withheld).toContain("Use as draft");
    const uncertain = render({ guestMessageId, draft: null, withheld: null, uncertain: { text: "The pool is heated.", reason: "Delivery may have succeeded." } });
    expect(uncertain).toContain('role="alert"');
    expect(uncertain).toContain("AI reply may have reached the guest");
    expect(uncertain).toContain("will not be sent again automatically");
    expect(uncertain).not.toContain("Use as draft");
    expect(uncertain).not.toContain("Use draft");
  });

  it("offers an email fact draft on request only", () => {
    const turn = { guestMessageId, draft: null, withheld: null, uncertain: null };
    expect(render(turn, { channel: "email", onPrepareEmail: () => {} })).toContain("Draft from approved facts");
    expect(render(turn, { channel: "line" })).toBe("");
    const prepared = render(turn, { channel: "email", onPrepareEmail: () => {}, emailDraft: { guestMessageId, kind: "proposal", text: "Late check-out: until 14:00.", evidence: [fact] } });
    expect(prepared).toContain("Use draft");
    expect(prepared).not.toContain("Draft from approved facts");
  });

  it("distinguishes no fact from unrecorded evidence on an automatic reply", () => {
    const row = (evidence: ReplyProvenance["evidence"]) => renderToStaticMarkup(createElement(ReplyProvenanceLine, {
      provenance: { messageId: "m" as ReplyProvenance["messageId"], model: undefined, outcome: undefined, evidence } }));
    expect(row([])).toContain("No fact used");
    expect(row(null)).toContain("Evidence not recorded");
    expect(row([{ ...fact, scope: "property", propertySlug: "pool-villa" }])).toContain("pool-villa only, rev 5");
  });

  it.each([
    { closed: false, permitted: false },
    { closed: true, permitted: false },
    { closed: true, permitted: true },
  ])("renders staff evidence with window closed = $closed and email permission = $permitted", ({ closed, permitted }) => {
    const html = renderToStaticMarkup(createElement(AdminSessionDetail, {
      canLoadOlderMessages: false, loadOlderMessages: () => {}, loadingTranscript: false, loadingOlderMessages: false, now: 100,
      messages: [
        { _id: "g", role: "user", content: "Is the pool heated?", timestamp: 1 },
        { _id: "a", role: "assistant", content: "Yes.", timestamp: 2 },
        { _id: "s", role: "assistant", source: "admin", content: "Staff note", timestamp: 3 },
      ] as Parameters<typeof AdminSessionDetail>[0]["messages"],
      selectedSession: { _id: "session" as never, channel: "instagram", createdAt: 1, isActive: false,
        visitorEmail: "hana.sato@example.test", ...(permitted ? { emailFollowUpAddress: "hana.sato@example.test" } : {}) },
      replyDraft: "", onReplyDraftChange: () => {}, onSendReply: async () => {}, replyPending: false, replyError: null, replyStatus: null,
      replyWindow: { applies: true, closesAt: closed ? 10 : 1000 },
      aiAssist: canUseDraft => createElement(AiTurnAssistView, {
        channel: "instagram", turn: { guestMessageId, uncertain: null, withheld: {text: "The pool is heated.", at: 2},
          draft: { kind: "proposal", text: "Check-out is at 11:00.", evidence: [fact] } },
        emailDraft: null, canUseDraft, busy: false, error: null, onUse: () => {}, onDiscard: () => {},
      }),
      messageFooter: message => createElement("span", null, `PROVENANCE-${message._id}`),
    }));
    expect(html).toContain("PROVENANCE-a");
    expect(html).not.toContain("PROVENANCE-g");
    expect(html).not.toContain("PROVENANCE-s");
    expect(html).toContain("Late check-out");
    expect(html).toContain("AI reply withheld");
    expect(html.includes("Open email draft")).toBe(closed && permitted);
    if (closed) {
      expect(html).toContain("reply window has ended");
      expect(html).not.toContain("Use as draft");
      expect(html).not.toContain("Use draft");
    } else {
      expect(html).toContain("Use as draft");
      expect(html).toContain("Use draft");
      expect(html.indexOf('data-testid="ai-turn-assist"')).toBeLessThan(html.indexOf("Type an admin reply"));
    }
  });
});
