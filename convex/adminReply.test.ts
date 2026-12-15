// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest, type TestConvex } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import * as staffReply from "./messaging/channels/staffReply";

// Passes through to the real sender unless a test makes it throw.
const { sendSpy } = vi.hoisted(() => ({ sendSpy: { throwNext: false } }));
vi.mock("./messaging/channels/staffReply", async (importOriginal) => {
  const original = await importOriginal<typeof staffReply>();
  return {
    ...original,
    sendStaffReply: (...args: Parameters<typeof original.sendStaffReply>) => {
      if (sendSpy.throwNext) {
        sendSpy.throwNext = false;
        throw new Error("unexpected sender bug");
      }
      return original.sendStaffReply(...args);
    },
  };
});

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
        requestId: "4e62d346-1968-4079-80dc-388dde56e2ef",
        content: "Hello from admin",
      }),
    ).rejects.toThrow(/Not authenticated/);
  });

  it("refuses a reply request id that is not a UUID", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await insertSession(t, "web");
    await expect(admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: "reply-1", content: "Hi" })).rejects.toThrow(/Invalid reply request/);
    expect(await t.run((ctx) => ctx.db.query("adminReplyAttempts").collect())).toEqual([]);
  });

  it("records one admin message after delivery and updates the session", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await insertSession(t, "web");

    const claim = await admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: "41c2e2ac-c381-46e4-876e-7ead82018343",
      content: "Hello from admin",
    });
    expect(claim).toMatchObject({ state: "new", channel: "web" });

    await admin.mutation(api.messaging.adminReply.complete, { requestId: "41c2e2ac-c381-46e4-876e-7ead82018343" });
    await admin.mutation(api.messaging.adminReply.complete, { requestId: "41c2e2ac-c381-46e4-876e-7ead82018343" });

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
      await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: "649cbcd0-b65f-4a5e-8b3c-21e81f014ca3", content: "Hello" }),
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
    await admin.mutation(api.messaging.adminReply.claim, { sessionId: sent, requestId: "bfa8a545-63c7-4749-886c-3cc03ecf42f5", content: "Hello" });
    const messageId = await admin.mutation(api.messaging.adminReply.complete, { requestId: "bfa8a545-63c7-4749-886c-3cc03ecf42f5", providerMessageIds: ["mid.staff"] });
    await admin.mutation(api.messaging.adminReply.claim, { sessionId: partial, requestId: "6fa4ecdd-2e85-4a13-81e0-674cbf1d6e92", content: "Long" });
    await admin.mutation(api.messaging.adminReply.fail, { requestId: "6fa4ecdd-2e85-4a13-81e0-674cbf1d6e92", error: "Instagram accepted 1 of 2 parts", providerMessageIds: ["mid.part"] });
    const rows = await t.run((ctx) => ctx.db.query("providerMessages").collect());
    expect(rows.find((row) => row.providerMessageId === "mid.staff")).toMatchObject({ sessionId: sent, messageId, status: "sent" });
    expect(rows.find((row) => row.providerMessageId === "mid.part")).toMatchObject({ sessionId: partial, status: "sent" });
    expect(rows.find((row) => row.providerMessageId === "mid.part")?.messageId).toBeUndefined();
  });

  it("uses the saved LINE recipient and refuses duplicate claims", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await insertSession(t, "line");
    const args = { sessionId, requestId: "f1b9bb0b-2717-4c7e-8025-eae21e74d541", content: "LINE reply" };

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
        requestId: "130c54e6-b93f-4c4d-8b06-cb652902ce1c",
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

  const rid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  type Channel = "web" | "line" | "facebook" | "instagram" | "whatsapp";
  async function claimed(channel: Channel, requestId: string, options: { content?: string; accountId?: string } = {}) {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: adminEmail, tokenIdentifier: "admin-token" });
    const sessionId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("conversations", {
        channel, createdAt: Date.now(), ...(channel === "web" ? {} : { channelRecipientId: `${channel}-guest` }),
        ...(options.accountId ? { channelAccountId: options.accountId } : {}),
      });
      await ctx.db.insert("messages", { sessionId: id, role: "user", content: "Hi", timestamp: Date.now() - 60_000 });
      return id;
    });
    expect(await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId, content: options.content ?? "Hello" })).toMatchObject({ state: "new" });
    return { t, admin, sessionId };
  }
  const deliver = (caller: { action: TestConvex<typeof schema>["action"] }, requestId: string) =>
    caller.action(api.messaging.adminReply.deliverChannel, { requestId });
  const attempt = (t: TestConvex<typeof schema>, requestId: string) =>
    t.run((ctx) => ctx.db.query("adminReplyAttempts").withIndex("by_requestId", (q) => q.eq("requestId", requestId)).unique());
  const providerRows = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query("providerMessages").collect());

  it("completes a Web reply without calling any provider", async () => {
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", send);
    const { t, admin, sessionId } = await claimed("web", rid(1));
    expect(await deliver(admin, rid(1))).toEqual({ ok: true });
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
    const { t, admin } = await claimed(channel, rid(2));
    expect(await deliver(admin, rid(2))).toEqual({ ok: true });
    expect(await attempt(t, rid(2))).toMatchObject({ status: "sent" });
    const message = await t.run((ctx) => ctx.db.query("messages").filter((q) => q.eq(q.field("source"), "admin")).unique());
    expect((await providerRows(t)).map((r) => ({ id: r.providerMessageId, messageId: r.messageId }))).toEqual(ids.map((id) => ({ id, messageId: message?._id })));
    // Replaying the request reports success without a second send.
    expect(await deliver(admin, rid(2))).toEqual({ ok: true });
    expect(send).toHaveBeenCalledOnce();
  });

  it("returns Meta's classified rejection and fails the attempt", async () => {
    vi.stubEnv("FACEBOOK_ACCESS_TOKEN", "fb");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => Response.json({ error: { code: 10, error_subcode: 2018278, message: "window" } }, { status: 400 })));
    const { t, admin, sessionId } = await claimed("facebook", rid(3));
    expect(await deliver(admin, rid(3))).toEqual({ ok: false, error: expect.stringMatching(/^Facebook Messenger rejected the reply \(400\): The 24-hour messaging window has closed/) });
    expect(await attempt(t, rid(3))).toMatchObject({ status: "failed" });
    expect(await t.run((ctx) => ctx.db.get(sessionId))).toMatchObject({ inboxReason: "send_failed" });
  });

  it("never retries an unconfirmed send", async () => {
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "wa");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "phone-1");
    const send = vi.fn<typeof fetch>(async () => { throw new TypeError("network"); });
    vi.stubGlobal("fetch", send);
    const { t, admin } = await claimed("whatsapp", rid(4));
    expect(await deliver(admin, rid(4))).toEqual({ ok: false, error: "WhatsApp delivery could not be confirmed. Check WhatsApp before resending." });
    await expect(deliver(admin, rid(4))).rejects.toThrow(/already attempted/);
    expect(send).toHaveBeenCalledOnce();
    expect(await attempt(t, rid(4))).toMatchObject({ status: "failed" });
  });

  it("closes the attempt as unconfirmed at once when the sender throws", async () => {
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "line");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>());
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { t, admin } = await claimed("line", rid(5));
    sendSpy.throwNext = true;
    expect(await deliver(admin, rid(5))).toEqual({ ok: false, error: "LINE delivery could not be confirmed. Check LINE before resending." });
    expect(await attempt(t, rid(5))).toMatchObject({ status: "failed", error: "LINE delivery could not be confirmed. Check LINE before resending." });
    expect(logged).toHaveBeenCalledWith("Staff channel reply threw", { channel: "line", message: "unexpected sender bug" });
    logged.mockRestore();
  });

  it("records the accepted parts of a partial Instagram send", async () => {
    vi.stubEnv("INSTAGRAM_ACCESS_TOKEN", "ig");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message_id: "mid.part1" }))
      .mockResolvedValueOnce(new Response("upstream", { status: 503 })));
    const { t, admin } = await claimed("instagram", rid(6), { content: "ก".repeat(400) });
    expect(await deliver(admin, rid(6))).toEqual({ ok: false, error: expect.stringMatching(/^Instagram accepted 1 of 2 message parts before failing\. Check Instagram before resending\./) });
    expect(await attempt(t, rid(6))).toMatchObject({ status: "failed" });
    expect((await providerRows(t)).map((r) => [r.providerMessageId, r.messageId])).toEqual([["mid.part1", undefined]]);
  });

  it("records the ids of a send the 90 s expiry closed first, and says it was sent", async () => {
    vi.stubEnv("FACEBOOK_ACCESS_TOKEN", "fb");
    const holder: { t?: TestConvex<typeof schema> } = {};
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => {
      await holder.t!.mutation(internal.messaging.inboxLifecycle.expireStaffSend, { requestId: rid(7) });
      return Response.json({ message_id: "mid.late" });
    }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { t, admin, sessionId } = await claimed("facebook", rid(7));
    holder.t = t;
    expect(await deliver(admin, rid(7))).toEqual({ ok: false, error: "Sent to the guest, but it timed out first, so the transcript does not show it. Do not resend." });
    expect(await attempt(t, rid(7))).toMatchObject({ status: "failed", error: "Reply confirmation timed out. Check the channel before resending." });
    expect(await providerRows(t)).toEqual([expect.objectContaining({ providerMessageId: "mid.late", sessionId, status: "sent" })]);
  });

  it("leaves a closed attempt untouched when the desk fails it", async () => {
    const { t, admin } = await claimed("facebook", rid(15));
    await t.mutation(internal.messaging.inboxLifecycle.expireStaffSend, { requestId: rid(15) });
    expect(await admin.mutation(api.messaging.adminReply.fail, { requestId: rid(15), error: "late", providerMessageIds: ["mid.desk"] })).toBeNull();
    expect(await providerRows(t)).toEqual([]);
    expect(await attempt(t, rid(15))).toMatchObject({ status: "failed", error: "Reply confirmation timed out. Check the channel before resending." });
  });

  it("reports an accepted reply whose transcript could not be confirmed", async () => {
    vi.stubEnv("FACEBOOK_ACCESS_TOKEN", "fb");
    const holder: { t?: TestConvex<typeof schema>; sessionId?: string } = {};
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () => {
      // The chat disappears mid-send, so neither the completion nor the failure can be recorded.
      await holder.t!.run((ctx) => ctx.db.delete(holder.sessionId as never));
      return Response.json({ message_id: "mid.orphan" });
    }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { t, admin, sessionId } = await claimed("facebook", rid(8));
    Object.assign(holder, { t, sessionId });
    expect(await deliver(admin, rid(8))).toEqual({ ok: false, error: "The channel accepted the reply, but the transcript did not update. Check before resending." });
  });

  it("sends from the account the claim validated, and re-checks an attempt that has none", async () => {
    vi.stubEnv("FACEBOOK_ACCESS_TOKENS", JSON.stringify({ "page-1": "tok-1", "page-2": "tok-2" }));
    const send = vi.fn<typeof fetch>(async () => Response.json({ message_id: "mid.1" }));
    vi.stubGlobal("fetch", send);
    const { t, admin, sessionId } = await claimed("facebook", rid(9), { accountId: "page-1" });
    await t.run((ctx) => ctx.db.patch(sessionId, { channelAccountId: "page-2" }));
    expect(await deliver(admin, rid(9))).toEqual({ ok: true });
    expect(send.mock.calls[0][0]).toBe("https://graph.facebook.com/v25.0/page-1/messages");

    vi.unstubAllEnvs();
    vi.stubEnv("FACEBOOK_ACCESS_TOKEN", "fb");
    const legacy = await claimed("facebook", rid(10));
    expect((await attempt(legacy.t, rid(10)))?.accountId).toBeUndefined();
    vi.stubEnv("FACEBOOK_PAGE_ID", "page-1");
    await legacy.t.run((ctx) => ctx.db.patch(legacy.sessionId, { channelAccountId: "page-2" }));
    await expect(deliver(legacy.admin, rid(10))).rejects.toThrow(/account mismatch/);
    expect(send).toHaveBeenCalledOnce();
  });

  it("only lets the claiming desk admin start the send, once, and keeps the desk from closing a Convex send", async () => {
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "line");
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", send);
    const { t, admin } = await claimed("line", rid(11));
    const other = await asTestOwner(t, { emailVerified: true, email: "other@example.com", tokenIdentifier: "other-token" });
    await expect(deliver(other, rid(11))).rejects.toThrow(/another sender/);
    const guest = t.withIdentity({ emailVerified: true, email: "guest@example.com", tokenIdentifier: "guest-token" });
    await expect(deliver(guest, rid(11))).rejects.toThrow();
    await expect(deliver(t, rid(11))).rejects.toThrow(/Not authenticated/);
    await expect(deliver(admin, rid(99))).rejects.toThrow(/not found/);
    await expect(deliver(admin, "not-a-uuid")).rejects.toThrow(/Invalid reply request/);
    expect(send).not.toHaveBeenCalled();

    // A started Convex send can only be closed by Convex: the old desk path is refused.
    await admin.mutation(internal.messaging.adminReply.beginChannelDelivery, { requestId: rid(11) });
    await expect(admin.mutation(api.messaging.adminReply.complete, { requestId: rid(11) })).rejects.toThrow(/another sender/);
    await expect(admin.mutation(api.messaging.adminReply.fail, { requestId: rid(11), error: "x" })).rejects.toThrow(/another sender/);
    await expect(deliver(admin, rid(11))).rejects.toThrow(/already attempted/);
    expect(send).not.toHaveBeenCalled();
    expect(await attempt(t, rid(11))).toMatchObject({ status: "pending" });
  });

  it("refuses a stale claim: one the expiry closed, or one the conversation moved on from", async () => {
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "line");
    const send = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", send);
    const { t, admin, sessionId } = await claimed("line", rid(12));
    await t.mutation(internal.messaging.inboxLifecycle.expireStaffSend, { requestId: rid(12) });
    await expect(deliver(admin, rid(12))).rejects.toThrow(/already attempted/);

    await t.run(async (ctx) => {
      await ctx.db.insert("adminReplyAttempts", { requestId: rid(13), sessionId, adminEmail, content: "Hi", status: "pending", createdAt: Date.now() });
      await ctx.db.patch(sessionId, { inboxSendRequestId: rid(14) });
    });
    await expect(deliver(admin, rid(13))).rejects.toThrow("This conversation changed before sending. Nothing was sent.");
    expect(send).not.toHaveBeenCalled();
  });
});
