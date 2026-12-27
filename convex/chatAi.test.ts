import { asTestOwner } from './testing/staff.test-support';
import { AI_KINDS } from './testing/ai.test-support';
import { generateTestReply, respondTest } from './testing/turn.test-support';
// @vitest-environment edge-runtime

import { convexTest } from "convex-test";
import { fixtureGuestToken, fixtureGuestTokenHash } from "./testing/fixtures.test-support";
import { describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { getResortRealityDisclosure } from "./shared/conciergeCopy";
import { handoffAcceptedReply } from "./shared/handoffCopy";
import { resortTodayLine } from "./concierge/prompt";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const adminEmail = "admin@example.com";

describe('concierge model routing', () => {
  const ordinary = 'Which villa is best for 4 adults?';
  const planning = 'Compare a 3-night stay for 4 adults under THB 25000 with massage options and recommend the best plan.';
  const openRouter = { AI_API_KEY: 'test-key' }, openAi = { AI_API_KEY: 'test-key', AI_API_BASE_URL: 'https://api.openai.com/v1' };
  it.each([
    { message: ordinary, env: openRouter, model: 'openai/gpt-6-luna', url: 'https://openrouter.ai/api/v1/chat/completions' },
    { message: planning, env: { ...openRouter, AI_SIMPLE_MODEL: 'z-ai/glm-5.3-flash', AI_COMPLEX_MODEL: '  ' }, model: 'z-ai/glm-5.3-flash', url: 'https://openrouter.ai/api/v1/chat/completions' },
    { message: planning, env: { ...openRouter, AI_COMPLEX_MODEL: ' openai/gpt-6.1-sol ' }, model: 'openai/gpt-6.1-sol', url: 'https://openrouter.ai/api/v1/chat/completions' },
    { message: ordinary, env: { ...openAi, AI_SIMPLE_MODEL: 'gpt-6-luna', AI_COMPLEX_MODEL: 'gpt-6.2-sol' }, model: 'gpt-6-luna', url: 'https://api.openai.com/v1/responses' },
    { message: planning, env: { ...openAi, AI_SIMPLE_MODEL: 'gpt-6-luna', AI_COMPLEX_MODEL: 'gpt-6.2-sol' }, model: 'gpt-6.2-sol', url: 'https://api.openai.com/v1/responses' },
    { message: planning, env: { ...openAi, AI_COMPLEX_MODEL: 'gpt-6.2-sol', OPENROUTER_API_KEY: 'k', AI_GUEST_MODEL: 'openrouter:z-ai/glm-5.3-flash' }, model: 'z-ai/glm-5.3-flash', url: 'https://openrouter.ai/api/v1/chat/completions' },
    { message: planning, env: { ...openAi, AI_COMPLEX_MODEL: 'gpt-6.2-sol', ANTHROPIC_API_KEY: 'k', AI_GUEST_MODEL: 'claude-haiku-5-5' }, model: 'claude-haiku-5-5', url: 'https://api.anthropic.com/v1/messages' },
  ])('$model answers "$message"', async ({ message, env, model, url }) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const said = { text: 'The host can help with your villa choices.' };
    const fetchMock = vi.fn(async (asked: string | URL, init?: RequestInit) => AI_KINDS.find(kind => kind.url === String(asked))!.says(said, JSON.parse(String(init?.body))));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const t = convexTest(schema, modules);
      const sessionId = await createWebSession(t);
      const result = await generateTestReply(t, { sessionId, userMessage: message });
      expect(result.model).toBe(model);
      expect(fetchMock.mock.calls.map(([asked]) => String(asked))).toEqual([url]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

async function adminTest(t: ReturnType<typeof convexTest>) {
  return await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
}

async function createWebSession(t: ReturnType<typeof convexTest>, propertySlug?: string) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("conversations", { guestTokenHash: fixtureGuestTokenHash,
      channel: "web",
      visitorId: `web-test-${Date.now()}-${Math.random()}`,
      ...(propertySlug ? { propertySlug } : {}),
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
    });
  });
}

describe("reply outcome evidence", () => {
  it.each([
    { text: "I'll look into this and get back to you.", outcome: "needs_staff" },
    { text: "ขอตรวจสอบก่อนแล้วจะแจ้งให้ทราบครับ", outcome: "needs_staff" },
    { text: "I'll check with the team. [[ANSWERED]]", outcome: "needs_staff" },
    { text: "Wi-Fi is included. You can contact our staff for further assistance. [[ANSWERED]]", outcome: "answered" },
    { text: "What date would you like? [[AWAITING_GUEST]]", outcome: "awaiting_guest" },
    { text: "Let me know if you want to check availability. [[AWAITING_GUEST]]", outcome: "awaiting_guest" },
  ])("keeps $outcome work visible for $text", async ({ text, outcome }) => {
    vi.stubEnv("AI_API_KEY", "test-key");
    vi.stubEnv("AI_API_BASE_URL", "https://ai.example.test/v1");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: text } }],
    }))));
    try {
      const t = convexTest(schema, modules);
      const sessionId = await createWebSession(t);
      const result = await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: "Do you have Wi-Fi?" });
      expect(result).toMatchObject({ outcome });
      expect(result.response).not.toMatch(/\[\[(ANSWERED|AWAITING_GUEST|NEEDS_STAFF)\]\]/);
      const session = await t.run(ctx => ctx.db.get(sessionId));
      expect(session?.inboxState).toBe(outcome === "needs_staff" ? "needs_staff" : "done");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("concierge without AI credentials", () => {
  it.each(AI_KINDS)("a key $name refuses: the guest reads a plain sentence and the team gets the chat", async ({ setting, key }) => {
    vi.stubEnv("AI_GUEST_MODEL", setting);
    vi.stubEnv(key, "test-key");
    const fetchMock = vi.fn(async () => Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const t = convexTest(schema, modules);
      const sessionId = await createWebSession(t);
      const result = await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: "Do you have Wi-Fi?" });
      expect(result).toMatchObject({ outcome: "needs_staff", response: handoffAcceptedReply("en", null) });
      expect((await t.run(ctx => ctx.db.get(sessionId)))?.inboxState).toBe("needs_staff");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it.each(["line", "facebook", "instagram", "whatsapp"] as const)("[%s] admits missing verified information and cannot claim a committed booking", async channel => {
    vi.stubEnv("AI_API_KEY", "");
    try {
      const t = convexTest(schema, modules);
      const sessionId = await createWebSession(t);
      await t.run(ctx => ctx.db.patch(sessionId, { channel }));
      const reply = await generateTestReply(t, {
        sessionId, userMessage: "I want to book a villa", siteUrl: "https://resort.test",
      });
      expect(reply.response).toContain("verified information");
      expect(reply.response).not.toContain("card below");
      expect(reply.committed).toBeUndefined();
      const bookings = await t.run(ctx => ctx.db.query("bookings").take(10));
      expect(bookings).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("records unanswered requests when no verified answer is available", async () => {
    vi.stubEnv("AI_API_KEY", "");
    try {
      const t = convexTest(schema, modules);
      const sessionId = await createWebSession(t);
      const hello = await generateTestReply(t, { sessionId, userMessage: "Hello!" });
      expect(hello.model).toBe("unknown_fallback");
      expect(await t.run(ctx => ctx.db.query("chatUnknownQuestions").take(10))).toHaveLength(1);
      const policy = await generateTestReply(t, { sessionId, userMessage: "Is helicopter transfer included?" });
      expect(policy.model).toBe("unknown_fallback");
      expect(policy.response).toContain("verified information");
      const reports = await t.run(ctx => ctx.db.query("chatUnknownQuestions").take(10));
      expect(reports).toHaveLength(2);
      expect(reports.map(report => report.userQuestion)).toContain("Is helicopter transfer included?");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("site mode (W11)", () => {
  const reality = "Is Auralis Cove a real luxury villa resort?";
  async function replies(mode?: "live") {
    vi.stubEnv("AI_API_KEY", "");
    const t = convexTest(schema, modules);
    // Going live needs the owner's own cancellation policy (settings.update).
    if (mode) await (await adminTest(t)).mutation(api.settings.settings.update, { business: { cancellationPolicy: "Full refund up to 7 days before check-in." }, switches: { siteMode: mode } });
    const sessionId = await createWebSession(t);
    return {
      reality: (await generateTestReply(t, { sessionId, userMessage: reality })).response,
      checkIn: (await generateTestReply(t, { sessionId, userMessage: "What time is check-in?" })).response,
    };
  }

  it("keeps the demo disclosure and demo-default labels in demo mode, the default", async () => {
    try {
      const demo = await replies();
      expect(demo.reality).toContain("demo/preview experience");
      expect(demo.checkIn).toBe("Demo default, not a host-confirmed policy: Check-in is from 14:00; check-out is by 11:00 (Asia/Bangkok).");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("answers as the resort's own site in live mode, with Settings facts as policy", async () => {
    try {
      const live = await replies("live");
      expect(live.reality).not.toMatch(/demo|preview/i);
      expect(live.checkIn).toBe("Check-in is from 14:00; check-out is by 11:00 (Asia/Bangkok).");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("chat AI guardrails", () => {
  it("does not claim real-world verification for English reality questions", () => {
    const reply = getResortRealityDisclosure(
      "Is Auralis Cove a real luxury villa resort?",
      "https://tour.helpgueststay.com/api/line/webhook",
    );

    expect(reply).toContain("demo/preview experience");
    expect(reply).toContain("should not claim it is a real-world verified resort");
    expect(reply).not.toContain("is a real luxury villa resort");
    expect(reply).not.toContain("/api/line/webhook");
  });

  it("does not claim real-world verification for Thai reality questions", () => {
    const reply = getResortRealityDisclosure("ที่พักนี้มีอยู่จริงไหม");

    expect(reply).toContain("เดโม/พรีวิว");
    expect(reply).toContain("ไม่ควรยืนยันว่าเป็นรีสอร์ตจริง");
  });

  it.each([
    { locale: "zh-CN", message: "Auralis Cove Retreat 是真的吗？", expected: "演示/预览" },
    { locale: "ja", message: "Auralis Cove Retreat は本当にあるリゾートですか？", expected: "デモ/プレビュー" },
    { locale: "ko", message: "Auralis Cove Retreat는 진짜 리조트인가요?", expected: "데모/미리보기" },
    { locale: "fr", message: "Auralis Cove Retreat est-il un vrai resort ?", expected: "démonstration/aperçu" },
    { locale: "de", message: "Ist Auralis Cove Retreat ein echtes Resort?", expected: "Demo-/Vorschau" },
    { locale: "es", message: "¿Es real Auralis Cove Retreat?", expected: "demo/vista previa" },
    { locale: "ru", message: "Auralis Cove Retreat настоящий курорт?", expected: "демо/предпросмотр" },
    { locale: "it", message: "Auralis Cove Retreat è un resort reale?", expected: "demo/anteprima" },
    { locale: "hi", message: "क्या Auralis Cove Retreat असली resort है?", expected: "demo/preview" },
  ])("does not claim real-world verification for $locale reality questions", ({ message, expected }) => {
    const reply = getResortRealityDisclosure(message);

    expect(reply).toContain(expected);
    expect(reply).toContain("Auralis Cove Retreat");
  });

  it.each([
    { locale: "en", message: "Is Auralis Cove a real luxury villa resort?", demo: "demo/preview" },
    { locale: "th", message: "ที่พักนี้มีอยู่จริงไหม", demo: "เดโม/พรีวิว" },
    { locale: "zh-CN", message: "Auralis Cove Retreat 是真的吗？", demo: "演示/预览" },
    { locale: "ja", message: "Auralis Cove Retreat は本当にあるリゾートですか？", demo: "デモ/プレビュー" },
    { locale: "ko", message: "Auralis Cove Retreat는 진짜 리조트인가요?", demo: "데모/미리보기" },
    { locale: "fr", message: "Auralis Cove Retreat est-il un vrai resort ?", demo: "démonstration/aperçu" },
    { locale: "de", message: "Ist Auralis Cove Retreat ein echtes Resort?", demo: "Demo-/Vorschau" },
    { locale: "es", message: "¿Es real Auralis Cove Retreat?", demo: "demo/vista previa" },
    { locale: "ru", message: "Auralis Cove Retreat настоящий курорт?", demo: "демо/предпросмотр" },
    { locale: "it", message: "Auralis Cove Retreat è un resort reale?", demo: "demo/anteprima" },
    { locale: "hi", message: "क्या Auralis Cove Retreat असली resort है?", demo: "demo/preview" },
  ])("answers $locale reality questions on a live site as the resort's own booking site", ({ message, demo }) => {
    const reply = getResortRealityDisclosure(message, "https://tour.helpgueststay.com/api/line/webhook", "Baan Sabai Villas");

    expect(reply).toContain("Baan Sabai Villas");
    expect(reply).not.toContain(demo);
    expect(reply).not.toMatch(/demo|preview|verified/i);
    expect(reply).not.toContain("/api/line/webhook");
  });

  it("does not intercept ordinary villa questions", () => {
    expect(getResortRealityDisclosure("Which villa is best for 4 adults?")).toBeNull();
    expect(getResortRealityDisclosure("Can I book the Pool Villa tomorrow?")).toBeNull();
    expect(getResortRealityDisclosure("마사지 예약할 수 있나요?")).toBeNull();
    expect(getResortRealityDisclosure("プールはありますか？")).toBeNull();
    expect(getResortRealityDisclosure("このリゾートにプールはありますか？")).toBeNull();
    expect(getResortRealityDisclosure("이 리조트에 마사지 서비스가 있나요?")).toBeNull();
  });

  it("catches Korean and Japanese questions about whether this resort exists", () => {
    expect(getResortRealityDisclosure("이 리조트가 있나요?")).toContain("데모/미리보기");
    expect(getResortRealityDisclosure("Auralis Cove Retreat はありますか？")).toContain("デモ/プレビュー");
  });
});

describe("retired question-bank routing", () => {
  it("answers a service question using live services, with no question-bank matching request", async () => {
    vi.stubEnv("AI_API_KEY", "test-key");
    vi.stubEnv("AI_API_BASE_URL", "https://ai.example.test/v1");
    try {
      const t = convexTest(schema, modules);
      await t.run(async (ctx) => {
        await ctx.db.insert("services", {
          slug: "thai-massage", name: "Traditional Thai Massage", description: "Thai massage",
          category: "Wellness", durationMin: 60, bufferMin: 15, price: 150000,
          currency: "THB", staffIds: [], status: "active", createdAt: Date.now(), updatedAt: Date.now(),
        });
      });
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const messages = JSON.parse(String(init?.body ?? "{}")).messages ?? [];
        // The retired semantic matcher is never invoked.
        expect(JSON.stringify(messages)).not.toContain("Candidate question-bank items");
        const toolResult = messages.find((message: { role: string }) => message.role === "tool");
        const message = toolResult
          ? { content: "มีบริการ Traditional Thai Massage ราคา ฿1,500 ครับ [[ANSWERED]]" }
          : { content: null, tool_calls: [{ id: "service-list", type: "function", function: { name: "list_services", arguments: JSON.stringify({ query: "Massage" }) } }] };
        return new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });
      });
      vi.stubGlobal("fetch", fetchMock);
      const sessionId = await createWebSession(t);

      const result = await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: "มีบริการอะไรบ้าง", locale: "th" });

      expect(result.response).toContain("Traditional Thai Massage");
      expect(result.response).toContain("฿1,500");
      expect("card" in result ? result.card : undefined).toMatchObject({ kind: "services", items: [{ title: "Traditional Thai Massage", lines: ["฿1,500", "60 นาที", "Wellness"] }] });
      expect(fetchMock.mock.calls.some(([, init]) => String((init as RequestInit)?.body).includes("list_services"))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("records a question when the concierge has no supporting facts", async () => {
    vi.stubEnv("AI_API_KEY", "test-key");
    vi.stubEnv("AI_API_BASE_URL", "https://ai.example.test/v1");
    try {
      const t = convexTest(schema, modules);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
        choices: [{ message: { content: "[[UNKNOWN]]" } }],
      }), { status: 200 })));
      const sessionId = await createWebSession(t);

      const result = await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: "Is helicopter transfer included?" });
      const unknownRows = await (await adminTest(t)).query(api.concierge.knowledge.adminListUnknownGroups, {
        status: "new",
      });

      expect(result.model).toBe("unknown_fallback");
      expect(unknownRows.groups[0]?.latest.userQuestion).toBe("Is helicopter transfer included?");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("a guest question with Claude", () => {
  const claude = (stop: string, content: unknown[]) => vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify({
    id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason: stop, stop_sequence: null, stop_details: null, usage: { input_tokens: 10, output_tokens: 5 },
  }), { headers: { "content-type": "application/json" } }));

  it.each([
    { stop: "end_turn", content: [{ type: "text", text: "Yes, by request. [[ANSWERED]]" }], model: "claude-haiku-5-5", asked: undefined },
    // Refused by Claude's safety check: handed to a person, like a question the AI has no answer to.
    { stop: "refusal", content: [], model: "unknown_fallback", asked: "Is helicopter transfer included?" },
  ])("$stop: answered by $model", async ({ stop, content, model, asked }) => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-claude-key");
    vi.stubEnv("AI_GUEST_MODEL", "claude-haiku-5-5");
    const fetchMock = claude(stop, content);
    vi.stubGlobal("fetch", fetchMock);
    try {
      const t = convexTest(schema, modules);
      const sessionId = await createWebSession(t);
      const result = await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: "Is helicopter transfer included?" });
      expect(result.model).toBe(model);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe("https://api.anthropic.com/v1/messages");
      const unknown = await (await adminTest(t)).query(api.concierge.knowledge.adminListUnknownGroups, { status: "new" });
      expect(unknown.groups[0]?.latest.userQuestion).toBe(asked);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("AI takeover", () => {
  it("records the guest message but skips the AI reply while staff has paused the AI", async () => {
    try {
      const t = convexTest(schema, modules);
      const sessionId = await createWebSession(t);
      await (await adminTest(t)).mutation(api.messaging.adminChat.setAiPaused, { sessionId, paused: true });

      const result = await respondTest(t, { guestToken: fixtureGuestToken,
        sessionId,
        userMessage: "Is Auralis Cove a real luxury villa resort?",
      });
      const transcript = await t.query(api.messaging.chat.getMessages, { guestToken: fixtureGuestToken, sessionId });

      expect(result).toMatchObject({ model: "ai_paused", aiPaused: true, response: "" });
      expect(transcript.map((message) => [message.role, message.content])).toEqual([
        ["user", "Is Auralis Cove a real luxury villa resort?"],
      ]);
      await expect(
        generateTestReply(t, { sessionId, userMessage: "Hello?", channel: "whatsapp" }),
      ).rejects.toThrow(/paused/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("resortTodayLine", () => {
  it("uses the Koh Samui date, not UTC", () => {
    expect(resortTodayLine(Date.parse("2026-09-27T20:00:00.000Z"))).toBe("Today is 2026-09-28 (Monday) in Koh Samui.");
  });
});
