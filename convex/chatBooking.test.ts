import { markBookingPaid } from './bookings/model';
import { generateTestReply } from './testing/turn.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
// @vitest-environment edge-runtime

import { convexTest } from "convex-test";
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

function isoInDays(days: number) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

const checkIn = isoInDays(30);
const checkOut = isoInDays(33);

async function setup(channel: "whatsapp" | "line" | "facebook" | "web" = "whatsapp") {
  const t = convexTest(schema, modules);
  const { propertyId, sessionId } = await t.run(async (ctx) => {
    const propertyId = await ctx.db.insert("properties", {
      slug: "pool-villa",
      name: "Pool Villa",
      tagline: "Private stay",
      description: "A private villa for testing.",
      pricePerNight: 1000000,
      currency: "THB",
      maxGuests: 4,
      bedrooms: 2,
      bathrooms: 2,
      area: 180,
      images: [],
      amenities: ["Private Pool"],
      tourRoomIds: [],
      directDiscountPercent: 1500,
      status: "active",
    });
    const sessionId = await ctx.db.insert("conversations", {
      channel,
      visitorId: `${channel}:guest`,
      ...(channel === "whatsapp" ? { visitorPhone: "66956823432", visitorName: "Rugby" } : {}),
      createdAt: Date.now(),
    });
    return { propertyId, sessionId };
  });
  return { t, propertyId, sessionId };
}

const stay = { propertySlug: "pool-villa", checkIn, checkOut, guests: 2, guestName: "Rugby" };

async function listBookings(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => await ctx.db.query("bookings").collect());
}

describe("AI chat booking", () => {
  it.each([-30, -2])("rejects historical and ongoing check-ins during preparation (%i days)", async (days) => {
    const { t, sessionId } = await setup();
    await expect(t.mutation(internal.bookings.bookings.prepareChatBooking, {
      sessionId, ...stay, checkIn: isoInDays(days), checkOut: isoInDays(days + 4),
    })).rejects.toThrow("in the past");
    expect(await listBookings(t)).toEqual([]);
  });

  it("revalidates past dates at chat confirmation", async () => {
    const { t, sessionId } = await setup();
    await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
    await t.run(async ctx => {
      const session = await ctx.db.get(sessionId);
      await ctx.db.patch(sessionId, {
        pendingBookingQuote: { ...session!.pendingBookingQuote!, checkIn: isoInDays(-2), checkOut: isoInDays(1) },
      });
    });
    await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })).rejects.toThrow("in the past");
    expect(await listBookings(t)).toEqual([]);
  });

  it("rejects an inactive property when preparing or confirming a chat booking", async () => {
    const { t, sessionId, propertyId } = await setup();
    await t.run(ctx => ctx.db.patch(propertyId, { status: "draft" }));
    await expect(t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay }))
      .rejects.toThrow("Property is not available for booking");
    await t.run(ctx => ctx.db.patch(propertyId, { status: "active" }));
    await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
    await t.run(ctx => ctx.db.patch(propertyId, { status: "archived" }));
    await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId }))
      .rejects.toThrow("Property is not available for booking");
  });
  it("rejects confirm_booking without a prepared quote", async () => {
    const { t, sessionId } = await setup();
    await expect(
      t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId }),
    ).rejects.toThrow("No prepared booking");
    expect(await listBookings(t)).toHaveLength(0);
  });

  it("rejects a stale quote", async () => {
    const { t, sessionId } = await setup();
    await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
    await t.run(async (ctx) => {
      const session = await ctx.db.get(sessionId);
      await ctx.db.patch(sessionId, {
        pendingBookingQuote: { ...session!.pendingBookingQuote!, createdAt: Date.now() - 16 * 60_000, expiresAt: Date.now() - 60_000 },
      });
    });

    await expect(
      t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId }),
    ).rejects.toThrow("expired");
    expect(await listBookings(t)).toHaveLength(0);
  });

  it("rejects dates that are already taken", async () => {
    const { t, sessionId, propertyId } = await setup();
    await t.run(async (ctx) => {
      await insertFixture(ctx, "bookings", {
        propertyId,
        guestName: "Someone",
        guestPhone: "+66000000000",
        checkIn: isoInDays(31),
        checkOut: isoInDays(35),
        guests: 2,
        nights: 4,
        subtotal: 4000000,
        discountAmount: 0,
        total: 4000000,
        currency: "THB",
        paymentStatus: "paid",
        status: "confirmed",
        createdAt: Date.now(),
      });
    });

    await expect(
      t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay }),
    ).rejects.toThrow("no longer available");
  });

  it("confirms once even if the guest says yes twice", async () => {
    const { t, sessionId } = await setup();
    await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });

    const first = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
    if (first.needsReview) throw new Error("Expected a confirmed booking");
    const second = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
    if (second.needsReview) throw new Error("Expected a confirmed booking");

    expect(second.bookingId).toBe(first.bookingId);
    expect(second.alreadyConfirmed).toBe(true);
    const bookings = await listBookings(t);
    expect(bookings).toHaveLength(1);
    expect(bookings[0]).toMatchObject({
      source: "whatsapp",
      chatSessionId: sessionId,
      status: "pending",
      total: 2550000,
      confirmationCode: first.confirmationCode,
    });
  });

  it("takes the WhatsApp phone from the session, not from model arguments", async () => {
    const { t, sessionId } = await setup("whatsapp");
    const summary = await t.mutation(internal.bookings.bookings.prepareChatBooking, {
      sessionId,
      ...stay,
      guestPhone: "+1 555 000 0000",
    });
    await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });

    expect(summary.guestPhone).toBe("66956823432");
    expect((await listBookings(t))[0].guestPhone).toBe("66956823432");
  });

  it("requires a phone number on channels without a verified one", async () => {
    const { t, sessionId } = await setup("facebook");
    await expect(
      t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay }),
    ).rejects.toThrow("phone number");

    const summary = await t.mutation(internal.bookings.bookings.prepareChatBooking, {
      sessionId,
      ...stay,
      guestPhone: "0812345678",
    });
    expect(summary.guestPhone).toBe("0812345678");
  });
});

type ToolCallSpec = { name: string; args?: Record<string, unknown> };

function aiResponse(content: string | null, toolCalls: ToolCallSpec[] = []) {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content,
            ...(toolCalls.length
              ? {
                  tool_calls: toolCalls.map((call, index) => ({
                    id: `call-${call.name}-${index}`,
                    type: "function",
                    function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
                  })),
                }
              : {}),
          },
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

async function runWithAi(
  responses: Response[],
  fn: (toolResults: string[]) => Promise<void>,
) {
  vi.stubEnv("AI_API_KEY", "test-key");
  vi.stubEnv("AI_API_BASE_URL", "https://ai.example.test/v1");
  const toolResults: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      const last = body.messages[body.messages.length - 1];
      if (last?.role === "tool") toolResults.push(last.content);
      return responses.shift() ?? aiResponse("done");
    }),
  );
  try {
    await fn(toolResults);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}

describe("AI chat booking through generateReply", () => {
  it("won't confirm in the same turn as prepare, then books after the guest says yes", async () => {
    const { t, sessionId } = await setup("line");
    const reply = (userMessage: string) =>
      generateTestReply(t, {
        sessionId: sessionId as Id<"conversations">,
        userMessage,
        channel: "line",
        siteUrl: "https://tour.example.com",
        bookingFlow: true,
      });

    await runWithAi(
      [
        aiResponse(null, [
          { name: "prepare_booking", args: { ...stay, guestPhone: "0812345678" } },
          { name: "confirm_booking" },
        ]),
        aiResponse("Pool Villa, 3 nights, ฿25,500. Reply yes to confirm."),
      ],
      async () => {
        const proposal = await reply(`Book pool villa ${checkIn} to ${checkOut} for 2, Rugby 0812345678`);
        expect(proposal.response).toContain("not booked yet");
        expect(proposal.response).toContain("THB 25,500");
        expect(proposal.response).toContain("Reply yes");
      },
    );
    expect(await listBookings(t)).toHaveLength(0);
    expect((await t.query(internal.messaging.chat.getSessionInternal, { sessionId }))?.bookingFlowAt).toBeGreaterThan(0);

    await runWithAi(
      [aiResponse(null, [{ name: "confirm_booking" }]), aiResponse("Booked!")],
      async () => {
        const result = await reply("yes");
        expect(result.response).toContain("payment is pending");
        expect(result.response).toContain("THB 25,500");
        expect(result.response).toContain("https://tour.example.com/booking/pay?bookingId=");
        expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
      },
    );
    const bookings = await listBookings(t);
    expect(bookings).toHaveLength(1);
    expect(bookings[0]).toMatchObject({ source: "line", guestPhone: "0812345678" });
  });

  it("reads the policy back, asks again after it changes, books the reviewed policy and shows it later (W11)", async () => {
    const { t, sessionId } = await setup("line");
    const owner = await asTestOwner(t, { emailVerified: true, email: "owner@example.com", tokenIdentifier: "owner" });
    const setPolicy = (cancellationPolicy: string) => owner.mutation(api.settings.settings.update, { business: { cancellationPolicy } });
    const reply = (userMessage: string) =>
      generateTestReply(t, { sessionId, userMessage, channel: "line", siteUrl: "https://tour.example.com", bookingFlow: true });
    await setPolicy("Full refund up to 7 days before arrival.");

    await runWithAi([aiResponse(null, [{ name: "prepare_booking", args: { ...stay, guestPhone: "0812345678" } }]), aiResponse("ok")], async () => {
      const proposal = await reply(`Book pool villa ${checkIn} to ${checkOut} for 2, Rugby 0812345678`);
      expect(proposal.response).toContain("Cancellation policy: Full refund up to 7 days before arrival.");
      expect(proposal.response).toContain("After you confirm, we hold the dates for 30 minutes while you pay.");
      expect(proposal.response).toContain("Reply yes");
    });

    // Staff change the policy before the guest's yes: the yes books nothing and the guest sees the new terms.
    await setPolicy("No refunds.");
    await runWithAi([aiResponse(null, [{ name: "confirm_booking" }]), aiResponse("ok")], async () => {
      const review = await reply("yes");
      expect(review.response).toContain("Our booking terms changed.");
      expect(review.response).toContain("Cancellation policy: No refunds.");
      expect(review.response).not.toContain("payment is pending");
    });
    expect(await listBookings(t)).toHaveLength(0);

    await runWithAi([aiResponse(null, [{ name: "confirm_booking" }]), aiResponse("ok")], async () => {
      expect((await reply("yes")).response).toContain("payment is pending");
    });
    const [booking] = await listBookings(t);
    expect(booking.policySnapshot).toMatchObject({ cancellationText: "No refunds." });

    // Later, the stay lookup shows the terms saved with the booking, not today's policy.
    await setPolicy("Free cancellation any time.");
    await runWithAi([aiResponse(null, [{ name: "get_my_bookings" }]), aiResponse("ok")], async () => {
      const status = await reply("My bookings?");
      expect(status.response).toContain("Cancellation terms for this booking: No refunds.");
      expect(status.response).not.toContain("Free cancellation any time.");
    });
  });

  it("tells the model the guest name and the proposal waiting for yes", async () => {
    const { t, sessionId } = await setup("whatsapp");
    const reply = (userMessage: string) =>
      generateTestReply(t, { sessionId, userMessage, channel: "whatsapp", bookingFlow: true });
    const systemPrompts: string[] = [];
    const captureSystemPrompt = () => {
      const fetchMock = vi.mocked(fetch);
      for (const [, init] of fetchMock.mock.calls) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { messages: Array<{ role: string; content: string }> };
        systemPrompts.push(body.messages[0].content);
      }
    };

    await runWithAi(
      [aiResponse(null, [{ name: "prepare_booking", args: stay }]), aiResponse("Reply yes to confirm.")],
      async () => {
        await reply(`Book pool villa ${checkIn} to ${checkOut} for 2`);
        captureSystemPrompt();
      },
    );
    expect(systemPrompts[0]).toContain("Guest name: Rugby");
    expect(systemPrompts[0]).not.toContain("HELD BOOKING");

    systemPrompts.length = 0;
    await runWithAi([aiResponse("ok")], async () => {
      await reply("yes");
      captureSystemPrompt();
    });
    expect(systemPrompts[0]).toContain(`PROPOSAL (no booking or hold yet) waiting for the guest's yes: Pool Villa, ${checkIn} to ${checkOut}, 2 guests, Rugby`);
  });

  it("forces a text reply when the model keeps calling tools", async () => {
    const { t, sessionId } = await setup("whatsapp");
    const toolCall = () => aiResponse(null, [{ name: "list_properties" }]);
    let finalRequestTools: unknown;
    await runWithAi([toolCall(), toolCall(), toolCall(), toolCall(), aiResponse("Here are our villas. [[ANSWERED]]")], async () => {
      const result = await generateTestReply(t, { sessionId, userMessage: "villas?", channel: "whatsapp" });
      const calls = vi.mocked(fetch).mock.calls;
      finalRequestTools = JSON.parse(String(calls[calls.length - 1][1]?.body)).tools;
      expect(result.response).toBe("Here are our villas.");
    });
    expect(finalRequestTools).toBeUndefined();
  });

  it("does not offer booking tools in web chat", async () => {
    const { t, sessionId } = await setup("web");
    await runWithAi(
      [aiResponse(null, [{ name: "prepare_booking", args: { ...stay, guestPhone: "0812345678" } }])],
      async (toolResults) => {
        await generateTestReply(t, { sessionId, userMessage: "book it", channel: "web" });
        expect(toolResults[0]).toContain("Unknown function: prepare_booking");
      },
    );
    expect(await listBookings(t)).toHaveLength(0);
  });
});

async function bookViaChat(t: ReturnType<typeof convexTest>, sessionId: Id<"conversations">, guestPhone?: string) {
  await t.mutation(internal.bookings.bookings.prepareChatBooking, {
    sessionId,
    ...stay,
    ...(guestPhone ? { guestPhone } : {}),
  });
  const confirmed = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
  if (confirmed.needsReview) throw new Error("Expected a confirmed booking");
  return confirmed;
}

describe("get_my_bookings / cancel_booking", () => {
  it("lists this chat's bookings, plus WhatsApp bookings under the verified number", async () => {
    const { t, sessionId, propertyId } = await setup("whatsapp");
    const booked = await bookViaChat(t, sessionId);
    await t.run(async (ctx) => {
      // A website booking with the same phone, and one with a different phone.
      for (const guestPhone of ["66956823432", "+66000000000"]) {
        await insertFixture(ctx, "bookings", {
          propertyId,
          guestName: "Web guest",
          guestPhone,
          accessToken: `token-${guestPhone}`,
          source: "web",
          checkIn: isoInDays(60),
          checkOut: isoInDays(62),
          guests: 2,
          nights: 2,
          subtotal: 2000000,
          discountAmount: 300000,
          total: 1700000,
          currency: "THB",
          paymentStatus: "pending",
          status: "pending",
          createdAt: Date.now(),
        });
      }
    });

    const bookings = await t.query(internal.bookings.bookings.listChatGuestBookings, { sessionId });

    expect(bookings).toHaveLength(2);
    expect(bookings.map((b) => b.reference)).toContain(booked.confirmationCode);
    expect(bookings.every((b) => b.accessToken)).toBe(true);
  });

  it("does not list bookings from another chat with the same typed phone", async () => {
    const { t, sessionId } = await setup("facebook");
    await bookViaChat(t, sessionId, "0812345678");
    const otherSession = await t.run(async (ctx) =>
      ctx.db.insert("conversations", { channel: "facebook", visitorId: "facebook:other", createdAt: Date.now() }),
    );

    expect(await t.query(internal.bookings.bookings.listChatGuestBookings, { sessionId: otherSession })).toHaveLength(0);
    await expect(
      t.mutation(internal.bookings.bookings.cancelChatBooking, {
        sessionId: otherSession,
        reference: (await listBookings(t))[0].confirmationCode!,
        turnStartedAt: Date.now(),
      }),
    ).rejects.toThrow("No booking with that reference");
  });

  it("only cancels after the guest confirms on a later turn, then blocks payment", async () => {
    const { t, sessionId, propertyId } = await setup("whatsapp");
    const { confirmationCode, bookingId } = await bookViaChat(t, sessionId);
    await t.run(async ctx => {
      for (const date of [checkIn, isoInDays(31), isoInDays(32)]) {
        await ctx.db.insert("availability", { propertyId, date, status: "booked", source: "direct", bookingId });
      }
    });
    const turn1 = Date.now();

    const first = await t.mutation(internal.bookings.bookings.cancelChatBooking, {
      sessionId, reference: confirmationCode.toLowerCase(), turnStartedAt: turn1,
    });
    const sameTurn = await t.mutation(internal.bookings.bookings.cancelChatBooking, {
      sessionId, reference: confirmationCode, turnStartedAt: turn1,
    });
    expect(first.state).toBe("needs_confirmation");
    expect(sameTurn.state).toBe("needs_confirmation");
    expect((await listBookings(t))[0].status).toBe("pending");

    const later = await t.mutation(internal.bookings.bookings.cancelChatBooking, {
      sessionId, reference: confirmationCode, turnStartedAt: Date.now() + 1,
    });
    expect(later.state).toBe("cancelled");
    expect((await listBookings(t))[0].status).toBe("cancelled");
    expect(await t.run(async ctx => (await ctx.db.query("availability").collect()).filter(row => row.bookingId === bookingId))).toEqual([]);

    await expect(
      t.run(ctx => markBookingPaid(ctx, bookingId, 'test')),
    ).rejects.toThrow("cancelled");
  });

  it("refuses to cancel paid bookings in chat", async () => {
    const { t, sessionId } = await setup("whatsapp");
    const { confirmationCode, bookingId } = await bookViaChat(t, sessionId);
    await t.run(ctx => markBookingPaid(ctx, bookingId, 'test'));

    await expect(
      t.mutation(internal.bookings.bookings.cancelChatBooking, {
        sessionId, reference: confirmationCode, turnStartedAt: Date.now(),
      }),
    ).rejects.toThrow("cancelled by the host");
  });

  it.each(["reserved", "submitted"] as const)("refuses to cancel in chat while a %s bank transfer check holds the stay (W1a)", async (state) => {
    const { t, sessionId } = await setup("whatsapp");
    const { confirmationCode, bookingId } = await bookViaChat(t, sessionId);
    const checkId = await t.run(async (ctx) => {
      const branchId = await seedTestBranch(ctx);
      const id = await ctx.db.insert("guestTransferChecks", {
        bookingId, branchId, attemptKey: "1", reference: confirmationCode, amountMinor: 100, currency: "THB", bookingRevision: 0,
        account: { version: 1, bankName: "Bank", accountName: "Resort", accountNumber: "1234567890" }, accountKey: "1234567890",
        subjectHash: "test", state, createdAt: Date.now(), dueAt: Date.now() + 3_600_000,
        ...(state === "submitted" ? { submittedAt: Date.now(), deadlineAt: Date.now() + 3_600_000 } : {}),
      });
      await ctx.db.patch(bookingId, { activeTransferCheckId: id });
      return id;
    });
    for (const turnStartedAt of [Date.now(), Date.now() + 1]) {
      await expect(t.mutation(internal.bookings.bookings.cancelChatBooking, { sessionId, reference: confirmationCode, turnStartedAt }))
        .rejects.toThrow("staff must check it before it can be cancelled");
    }
    expect((await listBookings(t))[0]).toMatchObject({ status: "pending", activeTransferCheckId: checkId });
  });

  it("cancels through generateReply across two guest messages", async () => {
    const { t, sessionId } = await setup("whatsapp");
    const { confirmationCode } = await bookViaChat(t, sessionId);
    const reply = (userMessage: string) =>
      generateTestReply(t, { sessionId, userMessage, channel: "whatsapp", bookingFlow: true });

    await runWithAi(
      [aiResponse(null, [{ name: "get_my_bookings" }, { name: "cancel_booking", args: { reference: confirmationCode } }]),
        aiResponse("Cancel this booking? Reply yes.")],
      async () => {
        const proposal = await reply("cancel my booking");
        expect(proposal.response).toContain("not been cancelled yet");
        expect(proposal.response).toContain(confirmationCode);
      },
    );
    expect((await listBookings(t))[0].status).toBe("pending");

    await new Promise((resolve) => setTimeout(resolve, 5));
    await runWithAi(
      [aiResponse(null, [{ name: "cancel_booking", args: { reference: confirmationCode } }]), aiResponse("Cancelled.")],
      async () => {
        expect((await reply("yes")).response).toContain(`Booking cancelled.\n${confirmationCode}`);
      },
    );
    expect((await listBookings(t))[0].status).toBe("cancelled");
  });
});
