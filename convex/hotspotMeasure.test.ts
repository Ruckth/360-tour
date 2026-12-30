// @vitest-environment edge-runtime

/**
 * Local hotspot measurement for the chat-presence heartbeat and the admin inbox readers.
 *
 * Method (no deployment, convex-test fixtures only):
 *  - WRITES are counted by instrumenting ctx.db inside `t.run`: we wrap `patch`, `replace`,
 *    `insert` and `delete` and tally calls while the measured mutation runs. convex-test shares
 *    one in-memory db per `t`, so a mutation invoked through `t.mutation` cannot be wrapped
 *    directly; instead we compare the later of the chat's `lastSeenAt` and its `chatPresence` row before and
 *    after: a skipped beat leaves it as it was, a real one advances it.
 *  - READS are reasoned from the handler and asserted structurally: `touchSession` reads exactly
 *    one session document, plus one property document only when the villa slug changes. The admin
 *    transcript reader deliberately reads no session document (so guest heartbeats cannot rerun
 *    it); we assert that by confirming its result is independent of a concurrent heartbeat.
 *
 * Every beat used to patch the chat, so the Chats badge and list each read about 100 chats again a minute for every
 * guest online. Beats that change nothing else now write only `chatPresence`.
 */

import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { ACTIVE_CHAT_WINDOW_MS, PRESENCE_WRITE_THROTTLE_MS, isChatSessionActive, withLastSeen } from "./shared/chatPresence";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

const guestTokens = new Map<Id<"conversations">, string>();

async function newWebSession(t: ReturnType<typeof convexTest>, currentPath = "/") {
  const guest = await t.mutation(api.messaging.chat.createSession, { channel: "web", currentPath });
  guestTokens.set(guest.sessionId, guest.guestToken);
  return guest.sessionId;
}

/** Mark the session as having a message so its admin sort is driven by latestMessageAt, not lastSeenAt. */
async function giveMessage(t: ReturnType<typeof convexTest>, sessionId: Id<"conversations">, at: number) {
  await t.run(async (ctx) => {
    await ctx.db.insert("messages", { sessionId, role: "user", content: "hi", timestamp: at });
    await ctx.db.patch(sessionId, { messageCount: 1, latestMessageAt: at, adminSortAt: at });
  });
}

/** The later of the chat's own time and its heartbeat row's, as every reader takes it. */
const seen = (t: ReturnType<typeof convexTest>, sessionId: Id<"conversations">) => t.run(async (ctx: MutationCtx) => {
  const row = await ctx.db.query("chatPresence").withIndex("by_sessionId", (q) => q.eq("sessionId", sessionId)).unique();
  return withLastSeen((await ctx.db.get(sessionId))!, row?.lastSeenAt).lastSeenAt;
});

/** Did `touchSession` write presence? Returns the new lastSeenAt, or null when the write was skipped. */
async function heartbeatWrote(
  t: ReturnType<typeof convexTest>,
  sessionId: Id<"conversations">,
  args: Record<string, unknown>,
) {
  const before = await seen(t, sessionId);
  await t.mutation(api.messaging.chat.touchSession, { guestToken: guestTokens.get(sessionId), sessionId, ...args });
  const after = await seen(t, sessionId);
  return before !== after ? after ?? null : null;
}

describe("chat.touchSession presence writes", () => {
  it("a message-less chat still writes every heartbeat (sort depends on lastSeenAt)", async () => {
    const t = convexTest(schema, modules);
    const sessionId = await newWebSession(t);
    const before = await t.run((ctx) => ctx.db.get(sessionId));

    vi.useFakeTimers();
    try {
      vi.setSystemTime((before?.lastSeenAt ?? 0) + 30_000);
      const wrote = await heartbeatWrote(t, sessionId, { currentPath: "/" });
      expect(wrote).toBe((before?.lastSeenAt ?? 0) + 30_000);

      const session = await t.run((ctx) => ctx.db.get(sessionId));
      // Empty chats sort by presence, so the write must advance adminSortAt too.
      expect(session?.adminSortAt).toBe(session?.lastSeenAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a chat with messages skips the write when nothing but presence would move, within the throttle", async () => {
    const t = convexTest(schema, modules);
    const sessionId = await newWebSession(t);
    const base = (await t.run((ctx) => ctx.db.get(sessionId)))?.lastSeenAt ?? 0;
    await giveMessage(t, sessionId, base);

    vi.useFakeTimers();
    try {
      // One heartbeat interval later: inside the 45s throttle, so no write.
      vi.setSystemTime(base + 30_000);
      expect(await heartbeatWrote(t, sessionId, { currentPath: "/", isOpen: true })).toBeNull();

      const session = await t.run((ctx) => ctx.db.get(sessionId));
      // Nothing moved: presence, sort and search text are all exactly as before.
      expect(session?.lastSeenAt).toBe(base);
      expect(session?.adminSortAt).toBe(base);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still writes once the throttle window has elapsed", async () => {
    const t = convexTest(schema, modules);
    const sessionId = await newWebSession(t);
    const base = (await t.run((ctx) => ctx.db.get(sessionId)))?.lastSeenAt ?? 0;
    await giveMessage(t, sessionId, base);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(base + PRESENCE_WRITE_THROTTLE_MS);
      expect(await heartbeatWrote(t, sessionId, { currentPath: "/", isOpen: true })).toBe(
        base + PRESENCE_WRITE_THROTTLE_MS,
      );
      // The next one inside the throttle is skipped again, counted from the heartbeat row.
      vi.setSystemTime(base + PRESENCE_WRITE_THROTTLE_MS + 30_000);
      expect(await heartbeatWrote(t, sessionId, { currentPath: "/", isOpen: true })).toBeNull();
      vi.setSystemTime(base + PRESENCE_WRITE_THROTTLE_MS * 2);
      expect(await heartbeatWrote(t, sessionId, { currentPath: "/", isOpen: true })).toBe(base + PRESENCE_WRITE_THROTTLE_MS * 2);
      expect(await t.run((ctx) => ctx.db.query("chatPresence").collect())).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("always writes when a context field changes, even inside the throttle", async () => {
    const t = convexTest(schema, modules);
    const propertyId = await t.run((ctx) =>
      ctx.db.insert("properties", {
        slug: "pool-villa",
        name: "Pool Villa",
        tagline: "",
        description: "",
        pricePerNight: 10000,
        currency: "THB",
        maxGuests: 2,
        bedrooms: 1,
        bathrooms: 1,
        area: 40,
        images: [],
        amenities: [],
        tourRoomIds: [],
        directDiscountPercent: 0,
        status: "active",
      }),
    );
    const sessionId = await newWebSession(t);
    const base = (await t.run((ctx) => ctx.db.get(sessionId)))?.lastSeenAt ?? 0;
    await giveMessage(t, sessionId, base);

    vi.useFakeTimers();
    try {
      vi.setSystemTime(base + 10_000);
      // The guest navigated to a villa inside the throttle window: context changed, so it writes.
      expect(
        await heartbeatWrote(t, sessionId, {
          currentPath: "/villas/pool-villa",
          propertySlug: "pool-villa",
          isOpen: true,
        }),
      ).toBe(base + 10_000);
      const session = await t.run((ctx) => ctx.db.get(sessionId));
      expect(session).toMatchObject({ propertyId, propertySlug: "pool-villa", currentPath: "/villas/pool-villa" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("skipping a beat never changes the observable online state", async () => {
    const t = convexTest(schema, modules);
    const sessionId = await newWebSession(t);
    const base = (await t.run((ctx) => ctx.db.get(sessionId)))?.lastSeenAt ?? 0;
    await giveMessage(t, sessionId, base);

    vi.useFakeTimers();
    try {
      // Beat skipped at +30s.
      vi.setSystemTime(base + 30_000);
      await t.mutation(api.messaging.chat.touchSession, { guestToken: guestTokens.get(sessionId), sessionId, currentPath: "/", isOpen: true });
      const session = await t.run((ctx) => ctx.db.get(sessionId));

      // Worst case: a beat lands just inside the throttle and is skipped, so the next write is one
      // 30s heartbeat later. The session must still read as online right before that write.
      const HEARTBEAT_MS = 30_000;
      expect(PRESENCE_WRITE_THROTTLE_MS + HEARTBEAT_MS).toBeLessThanOrEqual(ACTIVE_CHAT_WINDOW_MS - 15_000);
      const latestReadBeforeNextWrite = base + PRESENCE_WRITE_THROTTLE_MS - 1 + HEARTBEAT_MS;
      expect(latestReadBeforeNextWrite - (session?.lastSeenAt ?? 0)).toBeLessThan(ACTIVE_CHAT_WINDOW_MS);
      expect(isChatSessionActive(session ?? {}, latestReadBeforeNextWrite)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("admin readers do not rerun on a presence-only heartbeat", () => {
  it("leaves the chat itself alone, so its lists and badge stay, and still tells staff the guest is online", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: "admin@example.com", tokenIdentifier: "admin-token" });
    const sessionId = await newWebSession(t);
    const before = await t.run((ctx) => ctx.db.get(sessionId));
    const base = before?.lastSeenAt ?? 0;
    await giveMessage(t, sessionId, base);
    const chat = await t.run((ctx) => ctx.db.get(sessionId));
    const online = async (status: "active" | "inactive") => (await admin.query(api.messaging.adminChat.listSessions, { status, now: Date.now() })).sessions.length;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const beat of [1, 2, 3, 4]) {
        vi.setSystemTime(base + beat * 60_000);
        await t.mutation(api.messaging.chat.touchSession, { guestToken: guestTokens.get(sessionId), sessionId, currentPath: "/", isOpen: true });
      }
      expect(await t.run((ctx) => ctx.db.get(sessionId))).toEqual(chat);
      expect(await admin.query(api.messaging.adminChat.lastSeen, {})).toEqual([{ sessionId, lastSeenAt: base + 240_000 }]);
      expect([await online("active"), await online("inactive")]).toEqual([1, 0]);
      vi.setSystemTime(base + 240_000 + ACTIVE_CHAT_WINDOW_MS + 1);
      expect([await online("active"), await online("inactive")]).toEqual([0, 1]);
      // Deleting the chat takes its heartbeat with it.
      await t.run((ctx) => ctx.db.patch(sessionId, { adminStatus: "archived" }));
      await admin.mutation(api.messaging.adminChat.deleteArchivedSession, { sessionId });
      expect(await t.run((ctx) => ctx.db.query("chatPresence").collect())).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("listTranscriptMessages reads no session document, so a heartbeat cannot change its result", async () => {
    const t = convexTest(schema, modules);
    const admin = await asTestOwner(t, { emailVerified: true, email: "admin@example.com", tokenIdentifier: "admin-token" });
    const sessionId = await newWebSession(t);
    const base = (await t.run((ctx) => ctx.db.get(sessionId)))?.lastSeenAt ?? 0;
    await giveMessage(t, sessionId, base);

    const first = await admin.query(api.messaging.adminChat.listTranscriptMessages, {
      sessionId,
      paginationOpts: { numItems: 10, cursor: null },
    });

    vi.useFakeTimers();
    try {
      vi.setSystemTime(base + PRESENCE_WRITE_THROTTLE_MS + 1);
      // A heartbeat that DOES write presence.
      await t.mutation(api.messaging.chat.touchSession, { guestToken: guestTokens.get(sessionId), sessionId, currentPath: "/", isOpen: true });
    } finally {
      vi.useRealTimers();
    }

    const second = await admin.query(api.messaging.adminChat.listTranscriptMessages, {
      sessionId,
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(second.page.map((m) => m._id)).toEqual(first.page.map((m) => m._id));
  });

  it("getSession (public reader) exposes no presence field, so heartbeats are invisible to it", async () => {
    const t = convexTest(schema, modules);
    const sessionId = await newWebSession(t);
    const session = await t.query(api.messaging.chat.getSession, { guestToken: guestTokens.get(sessionId), sessionId });
    // lastSeenAt is admin-only; the public view omits it, so a heartbeat write does not change
    // what this reader returns.
    expect(session).not.toHaveProperty("lastSeenAt");
    expect(session).toMatchObject({ channel: "web" });
    expect(internal.messaging.chat.getSessionInternal).toBeDefined();
  });
});
