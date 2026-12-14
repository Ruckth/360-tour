// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from './_generated/api';
import { asAdmin, createHarness, guestSession } from './testing/harness';

it('measures same-turn handoffs and flags competing AI and staff replies regardless of send order', async () => {
  const t = createHarness(convexTest);
  const owner = await asAdmin(t);
  const guest = await guestSession(t);
  const start = Date.now() - 600_000;
  await t.run(async ctx => {
    const insertTurn = async (content: string, offset: number, outcome: 'answered' | 'needs_staff') => {
      const timestamp = start + offset;
      const userMessageId = await ctx.db.insert('messages', { sessionId: guest.sessionId, role: 'user', content, timestamp });
      const assistantMessageId = await ctx.db.insert('messages', {
        sessionId: guest.sessionId, role: 'assistant', content: 'Auris Cove reply', timestamp, replyToMessageId: userMessageId,
      });
      await ctx.db.insert('channelEvents', {
        channel: 'web', eventKey: content, eventType: 'message', sessionId: guest.sessionId,
        userMessageId, assistantMessageId, responseOutcome: outcome, status: 'replied',
        processingStartedAt: timestamp, processedAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
      });
      return userMessageId;
    };
    await insertTurn('Please ask the resort about an exception.', 0, 'needs_staff');
    const answered = await insertTurn('What time is check-out?', 60_000, 'answered');
    const handoff = await insertTurn('Can you arrange a later check-out?', 120_000, 'needs_staff');
    await ctx.db.insert('messages', {
      sessionId: guest.sessionId, role: 'assistant', source: 'admin', content: 'Check-out is at 11.',
      timestamp: start + 59_000, replyToMessageId: answered,
    });
    await ctx.db.insert('messages', {
      sessionId: guest.sessionId, role: 'assistant', source: 'admin', content: 'The team has arranged a late check-out.',
      timestamp: start + 180_000, replyToMessageId: handoff,
    });
  });
  await expect(owner.query(api.messaging.adminChat.chatQuality, {})).resolves.toMatchObject({
    sampled: 3, answered: 1, handoffs: 2, completedWaits: 1, waitP50: 60_000, waitP90: 60_000, duplicateAnswers: 1,
  });
});

it('samples turns, not the coalesced lines a turn answered', async () => {
  const t = createHarness(convexTest);
  const owner = await asAdmin(t);
  const guest = await guestSession(t);
  const now = Date.now();
  await t.run(async ctx => {
    for (let line = 0; line < 30; line++) {
      await ctx.db.insert('channelEvents', {
        channel: 'line', eventKey: `line-${line}`, eventType: 'message', sessionId: guest.sessionId, status: 'coalesced',
        processingStartedAt: now, createdAt: now - line, updatedAt: now,
      });
    }
    await ctx.db.insert('channelEvents', {
      channel: 'line', eventKey: 'turn', eventType: 'message', sessionId: guest.sessionId, status: 'replied',
      processingStartedAt: now, createdAt: now - 60, updatedAt: now,
    });
  });
  await expect(owner.query(api.messaging.adminChat.chatQuality, {})).resolves.toMatchObject({ sampled: 1 });
});
