// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import { buildAdminChatMetadataPatch } from './messaging/adminChatMetadata';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');

async function setup() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com' });
  return { t, admin };
}
type Test = Awaited<ReturnType<typeof setup>>['t'];
type Admin = Awaited<ReturnType<typeof setup>>['admin'];

type Fields = Partial<Omit<Doc<'conversations'>, '_id' | '_creationTime'>>;

/** A chat saved as the app saves it now: with every field its writers derive. */
async function chat(t: Test, fields: Fields, at = 1_000) {
  const row = { channel: 'web' as const, createdAt: at, latestMessageAt: at, messageCount: 1, ...fields };
  return await t.run(ctx => ctx.db.insert('conversations', { ...row, ...buildAdminChatMetadataPatch(row) }));
}
/** A chat saved before numbers were stored for search: only the old search text. */
async function oldChat(t: Test, fields: Fields, at = 1_000) {
  const row = { channel: 'web' as const, createdAt: at, latestMessageAt: at, messageCount: 1, adminSortAt: at, ...fields };
  return await t.run(ctx => ctx.db.insert('conversations', {
    ...row, adminSearchText: [fields.visitorName, fields.visitorPhone].filter(Boolean).join(' ').toLocaleLowerCase(),
  }));
}
async function newer(t: Test, count: number, fields: (index: number) => Fields = () => ({})) {
  await t.run(async ctx => {
    for (let index = 0; index < count; index++) {
      const at = 10_000 + index;
      const row = { channel: 'web' as const, createdAt: at, latestMessageAt: at, messageCount: 1, ...fields(index) };
      await ctx.db.insert('conversations', { ...row, ...buildAdminChatMetadataPatch(row) });
    }
  });
}
const search = (admin: Admin, query: string) =>
  admin.query(api.messaging.adminChat.listSessions, { searchQuery: query, status: 'all', adminStatus: 'all' });
const ids = async (admin: Admin, query: string) => (await search(admin, query)).sessions.map(session => session._id);

// 200 newer chats take a while to write on a busy machine.
describe('chat search by phone number', { timeout: 30_000 }, () => {
  it('finds a guest by ending or local number behind 200 newer chats', async () => {
    const { t, admin } = await setup();
    const old = await chat(t, { visitorName: 'Old Guest', visitorPhone: '+66812344821' });
    await newer(t, 200);
    for (const query of ['4821', '0812344821', '081 234 4821', '081-234-4821', '+66 81 234 4821', '44821']) {
      expect(await ids(admin, query), query).toEqual([old]);
    }
    // Part of a word is only looked for among the newest chats, and the search says so.
    expect(await search(admin, 'ues')).toMatchObject({ sessions: [], older: true });
  });

  it('finds a chat saved before the change the old way, and at any age once filled', async () => {
    vi.useFakeTimers();
    const { t, admin } = await setup();
    const old = await oldChat(t, { visitorName: 'Old Guest', visitorPhone: '+66812344821' });
    // Still among the newest: part of the number works as it did.
    expect(await ids(admin, '4821')).toEqual([old]);
    await newer(t, 200);
    // Older than that, the whole number still finds it, in any shape.
    expect(await ids(admin, '0812344821')).toEqual([old]);
    expect(await ids(admin, '4821')).toEqual([]);

    await t.mutation(internal.messaging.maintenance.fillChatPhoneSearch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await ids(admin, '4821')).toEqual([old]);
    // Run again: nothing left to write.
    expect(await t.mutation(internal.messaging.maintenance.fillChatPhoneSearch, {})).toMatchObject({ written: 0 });
    vi.useRealTimers();
  });

  it('keeps the numbers it is found by out of what the browser gets', async () => {
    const { t, admin } = await setup();
    const id = await chat(t, { visitorPhone: '+66812344821' });
    const [row] = (await search(admin, '4821')).sessions;
    const detail = await admin.query(api.messaging.adminChat.getSessionDetail, { sessionId: id });
    for (const session of [row, detail!.session]) {
      expect(session).not.toHaveProperty('visitorPhoneDigits');
      expect(session).not.toHaveProperty('visitorPhoneLast4');
    }
  });

  it('returns no strangers for a number: not from browser text, message words or typos', async () => {
    const { t, admin } = await setup();
    const right = await chat(t, { visitorName: 'Right Guest', visitorPhone: '081 234 4821' });
    await newer(t, 40, index => ({
      visitorId: `visitor-${index}-4821`, userAgent: 'Browser (Phone; Version 8; rv 1) 4821', platform: '2',
      screenSize: '4821x8', visitorPhone: '+66 89 000 4822',
    }));
    const talk = await chat(t, { visitorName: 'Other Guest' }, 50_000);
    await t.run(ctx => ctx.db.insert('messages', { sessionId: talk, role: 'user', content: 'Room 234 for 48 people', timestamp: 50_000 }));
    for (const query of ['4821', '081 234 4821']) expect(await ids(admin, query), query).toEqual([right]);
  });

  it('still finds a number a guest wrote in a message, and shows that line', async () => {
    const { t, admin } = await setup();
    const id = await chat(t, { visitorName: 'Writer' });
    await t.run(ctx => ctx.db.insert('messages', { sessionId: id, role: 'user', content: 'Please call me on 081-234-4821 after six', timestamp: 1_000 }));
    const found = await search(admin, '081-234-4821');
    expect(found.sessions.map(session => session._id)).toEqual([id]);
    expect(found.sessions[0]).toMatchObject({ match: expect.stringContaining('081-234-4821') });
  });

  it('shows the contact a number matched', async () => {
    const { t, admin } = await setup();
    await chat(t, { visitorName: 'Somchai', visitorPhone: '+66812344821' });
    expect((await search(admin, '4821')).sessions[0]).toMatchObject({ match: 'Phone +66812344821' });
  });
});

describe('chat search results', () => {
  it('searches finished chats too and shows the line that matched', async () => {
    const { t, admin } = await setup();
    const done = await chat(t, { visitorName: 'Finished Guest', adminStatus: 'resolved', inboxState: 'done' });
    await t.run(ctx => ctx.db.insert('messages', { sessionId: done, role: 'user', content: 'Is there a halal restaurant nearby?', timestamp: 1_000 }));
    await t.run(ctx => ctx.db.insert('messages', { sessionId: done, role: 'assistant', content: 'You are welcome.', timestamp: 2_000 }));
    const found = await search(admin, 'halal');
    expect(found.sessions).toMatchObject([{ _id: done, match: 'Is there a halal restaurant nearby?' }]);
    expect(found).toMatchObject({ limited: false });
  });

  it('says when only the first message hits are shown', async () => {
    const { t, admin } = await setup();
    const id = await chat(t, { visitorName: 'Talker' });
    await t.run(async ctx => {
      for (let index = 0; index <= 100; index++) await ctx.db.insert('messages', { sessionId: id, role: 'user', content: `breakfast ${index}`, timestamp: index });
    });
    expect(await search(admin, 'breakfast')).toMatchObject({ limited: true });
  });

  it('keeps typo matching for names', async () => {
    const { t, admin } = await setup();
    const maya = await chat(t, { visitorName: 'Maya Chen' });
    expect(await ids(admin, 'myaa')).toEqual([maya]);
  });

  it('asks for the chat desk', async () => {
    const { t } = await setup();
    await chat(t, { visitorPhone: '+66812344821' });
    await expect(t.query(api.messaging.adminChat.listSessions, { searchQuery: '4821' })).rejects.toThrow();
  });
});
