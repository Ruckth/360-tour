// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';
import { recordTestGuest } from './testing/messages.test-support';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');

it('says who wrote each desk reply, and which are your own (A04: 219)', async () => {
  const t = convexTest(schema, modules);
  const nok = await asTestOwner(t, { email: 'nok@example.com', emailVerified: true, tokenIdentifier: 'nok' });
  const ben = await asTestOwner(t, { email: 'ben@example.com', emailVerified: true, tokenIdentifier: 'ben' });
  await t.run(async ctx => {
    const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'nok@example.com')).unique();
    await ctx.db.patch(grant!._id, { displayName: 'Nok' });
  });
  const { sessionId } = await t.mutation(api.messaging.chat.createSession, { channel: 'web' });
  await recordTestGuest(t, { sessionId, content: 'Is breakfast included?' });
  for (const [staff, content, requestId] of [[nok, 'Yes, it is.', '8b04d5e3-775d-498e-8845-5efc5ca404d5'], [ben, 'From 7 to 10.', 'a9f0e61a-137d-46aa-8db5-3465e0801612']] as const) {
    await staff.mutation(api.messaging.adminReply.claim, { sessionId, requestId, content });
    await staff.mutation(api.messaging.adminReply.complete, { requestId });
  }
  const { page } = await ben.query(api.messaging.adminChat.listTranscriptMessages, { sessionId, paginationOpts: { numItems: 10, cursor: null } });
  expect(page.map(row => [row.content, row.staff])).toEqual([
    ['From 7 to 10.', { name: 'ben', mine: true }],
    ['Yes, it is.', { name: 'Nok', mine: false }],
    ['Is breakfast included?', undefined],
  ]);
});
