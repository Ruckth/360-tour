// @vitest-environment edge-runtime
// Whatever the search before this change found, today's search finds too. Each "old" function below
// is that search's reads and filter, run beside today's one on the same sample data.
// Left behind on purpose, so not sampled: hits on a guest's browser text, chats where a typed word
// only *contains* a short word of the record, and strangers who share one group of a phone number.

import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import type { QueryCtx } from './_generated/server';
import { buildAdminChatMetadataPatch, normalizeAdminSearchText } from './messaging/adminChatMetadata';
import schema from './schema';
import { looksLikePhone, phoneLast4, phoneLookupDigits } from './shared/phone';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');

async function setup() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com' });
  return { t, admin };
}

/** Every query must have found something before, and all of it must still be found. */
async function compare(queries: string[], before: (query: string) => Promise<string[]>, after: (query: string) => Promise<string[]>) {
  for (const query of queries) {
    const old = await before(query);
    expect(old, `old: ${query}`).not.toEqual([]);
    expect(await after(query), query).toEqual(expect.arrayContaining(old));
  }
}

async function oldBookingSearch(ctx: QueryCtx, raw: string) {
  const text = raw.toLowerCase(), digits = text.replace(/\D/g, '');
  const rows = [
    ...digits.length >= 3 ? await ctx.db.query('bookings').withIndex('by_guestPhoneDigits', q => q.eq('guestPhoneDigits', digits)).take(20) : [],
    ...text.includes('@') ? await ctx.db.query('bookings').withIndex('by_guestEmailNormalized', q => q.eq('guestEmailNormalized', text)).take(20) : [],
    ...await ctx.db.query('bookings').withIndex('by_confirmationCode', q => q.eq('confirmationCode', raw.toUpperCase())).take(5),
    ...await ctx.db.query('bookings').withSearchIndex('search_guestName', q => q.search('guestName', raw)).take(20),
    ...(await ctx.db.query('bookings').order('desc').take(1000)).filter(b => b.guestName.toLowerCase().includes(text)
      || (b.guestEmail ?? '').toLowerCase().includes(text) || (b.confirmationCode ?? '').toLowerCase().includes(text)
      || digits.length >= 3 && b.guestPhone.replace(/\D/g, '').includes(digits)),
  ];
  return [...new Set(rows.map(row => row._id))];
}

async function oldChatSearch(ctx: QueryCtx, raw: string) {
  const text = normalizeAdminSearchText(raw), words = text.split(' ');
  const contacts = await ctx.db.query('conversations').withSearchIndex('search_adminSearchText', q => q.search('adminSearchText', text)).take(50);
  const messages = await ctx.db.query('messages').withSearchIndex('search_content', q => q.search('content', raw)).take(100);
  const newest = (await ctx.db.query('conversations').withIndex('by_adminSortAt').order('desc').take(200)).filter(session => {
    const held = normalizeAdminSearchText(session.adminSearchText), parts = held.split(' ');
    return held.includes(text) || words.every(word => parts.some(part => part.includes(word)));
  });
  return [...new Set([...contacts.map(row => row._id), ...messages.map(row => row.sessionId), ...newest.map(row => row._id)])];
}

async function oldPickerSearch(ctx: QueryCtx, raw: string) {
  const email = raw.toLowerCase();
  const rows: Doc<'customers'>[] = [];
  for (const form of looksLikePhone(raw) ? phoneLookupDigits(raw) : []) {
    rows.push(...await ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', form)).take(20));
  }
  if (email.includes('@')) rows.push(...await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email)).take(20));
  rows.push(...await ctx.db.query('customers').withSearchIndex('search_name', q => q.search('name', raw)).take(20));
  return [...new Set(rows.filter(row => !row.archivedAt && !row.mergedInto).map(row => row._id))];
}

describe('search keeps what it found before', () => {
  it('stays', async () => {
    const { t, admin } = await setup();
    await t.run(async ctx => {
      const propertyId = await ctx.db.insert('properties', {
        slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 4, bedrooms: 1,
        bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
      });
      const guests = [
        { guestName: 'Ronald Example', guestPhone: '+66 81 234 4821', confirmationCode: 'CONF-2026-OLD123' },
        { guestName: 'สมชาย ใจดีมาก', guestPhone: '+66 89 000 1111' },
        { guestName: 'Nok2538', guestPhone: '089 222 3333', guestEmail: 'maya@example.org' },
      ];
      for (const guest of guests) {
        const guestPhoneDigits = guest.guestPhone.replace(/\D/g, '');
        await insertFixture(ctx, 'bookings', {
          ...guest, propertyId, guestPhoneDigits, guestPhoneLast4: phoneLast4(guestPhoneDigits), guestEmailNormalized: guest.guestEmail,
          checkIn: '2030-01-01', checkOut: '2030-01-02', guests: 2, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000,
          currency: 'THB', paymentStatus: 'pending', status: 'pending', createdAt: 1,
        });
      }
    });
    await compare(
      ['OLD123', '2026-old', 'conf-2026-old123', 'onald', 'ดีมาก', 'ใจดี', '@example.org', 'maya@', 'EXAMPLE', 'nok2', '2538',
        '821', '4821', '1234', '234 48', '234-4821\u202c', '66812344821'],
      query => t.run(ctx => oldBookingSearch(ctx, query)),
      async query => (await admin.query(api.bookings.admin.searchBookings, { query })).stays.map(row => row._id),
    );
  });

  it('chats', async () => {
    const { t, admin } = await setup();
    await t.run(async ctx => {
      const chats: Partial<Doc<'conversations'>>[] = [
        { visitorName: 'Nok2538' },
        { visitorName: 'Room 204 guest' },
        { visitorName: 'Somsak Prasert', visitorPhone: '+66 81 234 4821', currentPath: '/villas/garden',
          referrer: 'https://example.com/spring-offer', timeZone: 'Asia/Tokyo', browserLanguage: 'ja-JP' },
        { visitorName: 'Maya Chen', visitorEmail: 'maya@example.org' },
        { visitorName: 'สมชาย ใจดี' },
        { visitorName: 'Handle Only', visitorContactApp: 'line', visitorContactHandle: '089\u2011555\u20117788' },
      ];
      for (const [index, fields] of chats.entries()) {
        const row = { channel: 'web' as const, createdAt: index + 1, latestMessageAt: index + 1, messageCount: 1, ...fields };
        const id = await ctx.db.insert('conversations', { ...row, ...buildAdminChatMetadataPatch(row) });
        if (index === 0) await ctx.db.insert('messages', { sessionId: id, role: 'user', content: 'My voucher is ABC123', timestamp: 1 });
      }
    });
    await compare(
      ['2538', '204', 'ok25', 'rasert', 'room 2', 'ใจดี', '@example.org', 'maya@', 'example.com', 'tokyo', 'ja-jp', 'garden',
        '234', '4821', '7788', 'abc123', 'voucher'],
      query => t.run(ctx => oldChatSearch(ctx, query)),
      async query => (await admin.query(api.messaging.adminChat.listSessions, { searchQuery: query, status: 'all', adminStatus: 'all' })).sessions.map(row => row._id),
    );
  });

  it('customer pickers', async () => {
    const { t, admin } = await setup();
    await t.run(async ctx => {
      const stamps = { createdBy: 'test', createdAt: 1, updatedAt: 1 };
      await ctx.db.insert('customers', { ...stamps, name: 'Maya Chen', email: 'maya@example.org', emailNormalized: 'maya@example.org' });
      await ctx.db.insert('customers', { ...stamps, name: 'Lee 2024', phone: '089 222 3333', phoneDigits: '0892223333', phoneLast4: '3333' });
      await ctx.db.insert('customers', { ...stamps, name: 'Somsak Prasert', phone: '+66 81 234 4821', phoneDigits: '66812344821', phoneLast4: '4821' });
    });
    await compare(
      ['maya', 'maya@example.org', 'Maya other@example.org', 'Lee 2024', '2024', '089 222 3333', '0812344821', 'Som', 'Prasert'],
      query => t.run(ctx => oldPickerSearch(ctx, query)),
      async query => (await admin.query(api.pos.customers.searchCustomers, { query })).map(row => row._id),
    );
  });
});
