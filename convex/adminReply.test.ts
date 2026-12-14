// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const adminEmail = "admin@example.com";

async function insertSession(t: ReturnType<typeof convexTest>, channel: "web" | "line" | "facebook") {
  return await t.run((ctx) =>
    ctx.db.insert("conversations", {
      channel,
      ...(channel === "line" ? { visitorContactHandle: "Uline123" } : {}),
      ...(channel === "facebook" ? { visitorContactHandle: "fb-user-123" } : {}),
      createdAt: Date.now(),
    }),
  );
}

describe("admin replies", () => {
  it("requires an allowlisted admin before claiming a reply", async () => {
    const t = convexTest(schema, modules);
    const sessionId = await insertSession(t, "web");

    await expect(
      t.mutation(api.messaging.adminReply.claim, {
        sessionId,
        requestId: "reply-1",
        content: "Hello from admin",
      }),
    ).rejects.toThrow(/Not authenticated/);
  });

  it("records one admin message after delivery and updates the session", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await insertSession(t, "web");

    const claim = await admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: "reply-2",
      content: "Hello from admin",
    });
    expect(claim).toMatchObject({ state: "new", channel: "web" });

    await admin.mutation(api.messaging.adminReply.complete, { requestId: "reply-2" });
    await admin.mutation(api.messaging.adminReply.complete, { requestId: "reply-2" });

    const messages = await admin.query(api.messaging.adminChat.listTranscriptMessages, {
      sessionId,
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(messages.page).toMatchObject([
      { role: "assistant", source: "admin", content: "Hello from admin" },
    ]);
    const session = await t.run((ctx) => ctx.db.get(sessionId));
    expect(session?.messageCount).toBe(1);
    // A completed issue releases takeover so AI can handle the next guest turn.
    expect(session).toMatchObject({ adminStatus: "resolved", inboxState: "done", resolutionSource: "staff" });
    expect(session?.aiPaused).toBeUndefined();
  });

  it("allows a Facebook reply inside the 24-hour window", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await insertSession(t, "facebook");
    await t.run((ctx) =>
      ctx.db.insert("messages", {
        sessionId,
        role: "user",
        content: "Hi",
        timestamp: Date.now() - 60_000,
      }),
    );
    expect(
      await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: "reply-5", content: "Hello" }),
    ).toMatchObject({ state: "new", channel: "facebook", recipient: "fb-user-123" });
  });

  it("records Meta message ids from staff replies, linking only a completed reply to the transcript", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sent = await insertSession(t, "facebook");
    const partial = await insertSession(t, "facebook");
    for (const sessionId of [sent, partial]) {
      await t.run((ctx) => ctx.db.insert("messages", { sessionId, role: "user", content: "Hi", timestamp: Date.now() - 60_000 }));
    }
    await admin.mutation(api.messaging.adminReply.claim, { sessionId: sent, requestId: "reply-mid", content: "Hello" });
    const messageId = await admin.mutation(api.messaging.adminReply.complete, { requestId: "reply-mid", providerMessageIds: ["mid.staff"] });
    await admin.mutation(api.messaging.adminReply.claim, { sessionId: partial, requestId: "reply-part", content: "Long" });
    await admin.mutation(api.messaging.adminReply.fail, { requestId: "reply-part", error: "Instagram accepted 1 of 2 parts", providerMessageIds: ["mid.part"] });
    const rows = await t.run((ctx) => ctx.db.query("providerMessages").collect());
    expect(rows.find((row) => row.providerMessageId === "mid.staff")).toMatchObject({ sessionId: sent, messageId, status: "sent" });
    expect(rows.find((row) => row.providerMessageId === "mid.part")).toMatchObject({ sessionId: partial, status: "sent" });
    expect(rows.find((row) => row.providerMessageId === "mid.part")?.messageId).toBeUndefined();
  });

  it("uses the saved LINE recipient and refuses duplicate claims", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await insertSession(t, "line");
    const args = { sessionId, requestId: "reply-3", content: "LINE reply" };

    expect(await admin.mutation(api.messaging.adminReply.claim, args)).toMatchObject({
      state: "new",
      channel: "line",
      recipient: "Uline123",
    });
    expect(await admin.mutation(api.messaging.adminReply.claim, args)).toMatchObject({
      state: "pending",
    });
  });

  it("rejects a Facebook reply outside the visitor response window", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await insertSession(t, "facebook");
    await expect(
      admin.mutation(api.messaging.adminReply.claim, {
        sessionId,
        requestId: "reply-4",
        content: "Too late",
      }),
    ).rejects.toThrow(/within 24 hours/);
  });
});

describe("staff channel replies delivered from Convex", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function claimed(channel: "web" | "line" | "facebook" | "instagram" | "whatsapp", requestId: string, content = "Hello") {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("conversations", {
        channel, createdAt: Date.now(), ...(channel === "web" ? {} : { channelRecipientId: `${channel}-guest` }),
      });
      await ctx.db.insert("messages", { sessionId: id, role: "user", content: "Hi", timestamp: Date.now() - 60_000 });
      return id;
    });
    expect(await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId, content })).toMatchObject({ state: "new" });
    return { t, admin, sessionId };
  }
  const attempt = (t: TestConvex<typeof schema>, requestId: string) =>
    t.run((ctx) => ctx.db.query("adminReplyAttempts").withIndex("by_requestId", (q) => q.eq("requestId", requestId)).unique());
  const providerRows = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query("providerMessages").collect());

  it("completes a Web reply without calling any provider", async () => {
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", send);
    const { t, admin, sessionId } = await claimed("web", "web-1");
    expect(await admin.action(api.messaging.adminReply.deliverChannel, { requestId: "web-1" })).toEqual({ ok: true });
    expect(send).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.get(sessionId))).toMatchObject({ inboxState: "done", messageCount: 1 });
  });

  it.each([
    ["facebook", { FACEBOOK_ACCESS_TOKEN: "fb" }, { message_id: "mid.fb" }, ["mid.fb"]],
    ["instagram", { INSTAGRAM_ACCESS_TOKEN: "ig" }, { message_id: "mid.ig" }, ["mid.ig"]],
    ["whatsapp", { WHATSAPP_ACCESS_TOKEN: "wa", WHATSAPP_PHONE_NUMBER_ID: "phone-1" }, { messages: [{ id: "wamid.1" }] }, ["wamid.1"]],
    ["line", { LINE_CHANNEL_ACCESS_TOKEN: "line" }, { sentMessages: [{ id: "line-1" }] }, []],
  ] as const)("sends a %s reply once and records its provider ids against the transcript message", async (channel, env, answer, ids) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const send = vi.fn<typeof fetch>(async () => Response.json(answer));
    vi.stubGlobal("fetch", send);
    const { t, admin } = await claimed(channel, `${channel}-ok`);
    expect(await admin.action(api.messaging.adminReply.deliverChannel, { requestId: `${channel}-ok` })).toEqual({ ok: true });
    const row = await attempt(t, `${channel}-ok`);
    expect(row).toMatchObject({ status: "sent" });
    const message = await t.run((ctx) => ctx.db.query("messages").filter((q) => q.eq(q.field("source"), "admin")).unique());
    expect((await providerRows(t)).map((r) => ({ id: r.providerMessageId, messageId: r.messageId }))).toEqual(ids.map((id) => ({ id, messageId: message?._id })));
    // Replaying the request reports success without a second send.
    expect(await admin.action(api.messaging.adminReply.deliverChannel, { requestId: `${channel}-ok` })).toEqual({ ok: true });
    expect(send).toHaveBeenCalledOnce();
  });

  it("returns Meta's classified rejection and fails the attempt", async () => {
    vi.stubEnv("FACEBOOK_ACCESS_TOKEN", "fb");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ error: { code: 10, error_subcode: 2018278, message: "window" } }, { status: 400 })));
    const { t, admin, sessionId } = await claimed("facebook", "fb-rejected");
    const result = await admin.action(api.messaging.adminReply.deliverChannel, { requestId: "fb-rejected" });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Facebook Messenger rejected the reply \(400\): The 24-hour messaging window has closed/) });
    expect(await attempt(t, "fb-rejected")).toMatchObject({ status: "failed" });
    expect(await t.run((ctx) => ctx.db.get(sessionId))).toMatchObject({ inboxReason: "send_failed" });
  });

  it("never retries an unconfirmed send", async () => {
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "wa");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "phone-1");
    const send = vi.fn<typeof fetch>(async () => { throw new TypeError("network"); });
    vi.stubGlobal("fetch", send);
    const { t, admin } = await claimed("whatsapp", "wa-lost");
    expect(await admin.action(api.messaging.adminReply.deliverChannel, { requestId: "wa-lost" }))
      .toEqual({ ok: false, error: "WhatsApp delivery could not be confirmed. Check WhatsApp before resending." });
    await expect(admin.action(api.messaging.adminReply.deliverChannel, { requestId: "wa-lost" })).rejects.toThrow(/already attempted/);
    expect(send).toHaveBeenCalledOnce();
    expect(await attempt(t, "wa-lost")).toMatchObject({ status: "failed" });
  });

  it("records the accepted parts of a partial Instagram send", async () => {
    vi.stubEnv("INSTAGRAM_ACCESS_TOKEN", "ig");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message_id: "mid.part1" }))
      .mockResolvedValueOnce(new Response("upstream", { status: 503 })));
    const { t, admin } = await claimed("instagram", "ig-partial", "ก".repeat(400));
    const result = await admin.action(api.messaging.adminReply.deliverChannel, { requestId: "ig-partial" });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Instagram accepted 1 of 2 message parts before failing\. Check Instagram before resending\./) });
    expect(await attempt(t, "ig-partial")).toMatchObject({ status: "failed" });
    expect((await providerRows(t)).map((r) => [r.providerMessageId, r.messageId])).toEqual([["mid.part1", undefined]]);
  });

  it("only lets the claiming admin start the send, once, and keeps the desk from closing a Convex send", async () => {
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "line");
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", send);
    const { t, admin } = await claimed("line", "line-owned");
    const other = await asTestOwner(t, { emailVerified: true, email: "other@example.com", tokenIdentifier: "other-token" });
    await expect(other.action(api.messaging.adminReply.deliverChannel, { requestId: "line-owned" })).rejects.toThrow(/another sender/);
    await expect(admin.action(api.messaging.adminReply.deliverChannel, { requestId: "missing" })).rejects.toThrow(/not found/);
    expect(send).not.toHaveBeenCalled();

    // A started Convex send can only be closed by Convex: the old desk path is refused.
    await admin.mutation(internal.messaging.adminReply.beginChannelDelivery, { requestId: "line-owned" });
    await expect(admin.mutation(api.messaging.adminReply.complete, { requestId: "line-owned" })).rejects.toThrow(/another sender/);
    await expect(admin.action(api.messaging.adminReply.deliverChannel, { requestId: "line-owned" })).rejects.toThrow(/already attempted/);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a stale claim that the 90 s expiry already closed", async () => {
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "line");
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", send);
    const { t, admin } = await claimed("line", "line-stale");
    await t.mutation(internal.messaging.inboxLifecycle.expireStaffSend, { requestId: "line-stale" });
    await expect(admin.action(api.messaging.adminReply.deliverChannel, { requestId: "line-stale" })).rejects.toThrow(/already attempted/);
    expect(send).not.toHaveBeenCalled();
  });
});

