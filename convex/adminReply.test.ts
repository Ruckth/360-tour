// @vitest-environment edge-runtime

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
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
