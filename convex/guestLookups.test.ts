// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { ActionCtx } from './_generated/server';
import type { Id } from './_generated/dataModel';
import { executeTool } from './concierge/tools/dispatcher';
import { replyCardFromTool } from './shared/replyCards';
import { buildServiceRangeOffer } from './shared/serviceRange';
import schema from './schema';
import { insertFixture } from './testing/completeFixture.test-support';

const modules = import.meta.glob('./**/*.ts');
const isoInDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const checkIn = isoInDays(30);
const checkOut = isoInDays(33);

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ctx => {
    const villa = (slug: string, extra: Record<string, unknown> = {}) => ctx.db.insert('properties', {
      slug, name: slug, tagline: 'Private stay', description: 'Test villa', pricePerNight: 1000000, directDiscountPercent: 1500,
      currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 180, amenities: [], images: [], tourRoomIds: [], status: 'active', ...extra
    });
    const free = await villa('free-villa');
    const booked = await villa('booked-villa');
    const blocked = await villa('blocked-villa');
    const backToBack = await villa('turnover-villa');
    const ranged = await villa('ranged-villa', { rangedPrice: { minimum: 900000, maximum: 1200000, deposit: 200000, conditions: 'Depends on the season.' } });
    const small = await villa('small-villa', { maxGuests: 2 });
    await villa('draft-villa', { status: 'draft' });
    const sessionId = await ctx.db.insert('conversations', { channel: 'whatsapp', visitorId: 'whatsapp:guest', visitorPhone: '66956823432', visitorName: 'Rugby', createdAt: Date.now() });
    const stay = (propertyId: Id<'properties'>, from: string, to: string) => insertFixture(ctx, 'bookings', {
      propertyId, guestName: 'Other', guestPhone: '+66000000000', accessToken: `token-${propertyId}-${from}`, source: 'web',
      checkIn: from, checkOut: to, guests: 2, nights: 2, subtotal: 2000000, discountAmount: 0, total: 2000000, currency: 'THB',
      paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now()
    });
    await stay(booked, isoInDays(32), isoInDays(34));
    await stay(backToBack, isoInDays(28), checkIn);
    await stay(backToBack, checkOut, isoInDays(35));
    await ctx.db.insert('availability', { propertyId: blocked, date: isoInDays(31), status: 'blocked', source: 'manual' });
    return { sessionId, free, booked, blocked, backToBack, ranged, small };
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const ctx = { runQuery: t.query, runMutation: t.mutation } as unknown as ActionCtx;
    const properties = await t.query(api.catalog.properties.list, {});
    return JSON.parse(await executeTool(ctx, name, args, properties as never, { sessionId: ids.sessionId, siteUrl: 'https://resort.example', turnStartedAt: Date.now() }));
  };
  return { t, ...ids, call };
}

describe('find_available_villas', () => {
  it('agrees with check_availability for every villa', async () => {
    const { call } = await setup();
    const result = await call('find_available_villas', { checkIn, checkOut });
    const free = result.properties.map((p: { slug: string }) => p.slug).sort();
    expect(free).toEqual(['free-villa', 'ranged-villa', 'small-villa', 'turnover-villa']);
    expect(result.notAvailable.sort()).toEqual(['blocked-villa', 'booked-villa']);
    for (const slug of ['free-villa', 'booked-villa', 'blocked-villa', 'turnover-villa', 'ranged-villa', 'small-villa']) {
      const single = await call('check_availability', { propertySlug: slug, checkIn, checkOut });
      expect([slug, single.available]).toEqual([slug, free.includes(slug)]);
    }
  });

  it('prices a fixed villa and a range villa in baht, with the deposit', async () => {
    const { call } = await setup();
    const result = await call('find_available_villas', { checkIn, checkOut });
    const bySlug = Object.fromEntries(result.properties.map((p: { slug: string }) => [p.slug, p]));
    expect(bySlug['free-villa']).toMatchObject({ nights: 3, pricePerNight: 10000, listedTotal: 30000, discountPercent: 15, discountAmount: 4500, directTotal: 25500 });
    expect(bySlug['ranged-villa'].range).toMatchObject({ minimumTotal: 22950, maximumTotal: 30600, dueNow: 6000 });
    expect(bySlug['ranged-villa'].directTotal).toBeUndefined();
  });

  it('reports villas too small for the party separately', async () => {
    const { call } = await setup();
    const result = await call('find_available_villas', { checkIn, checkOut, guests: 3 });
    expect(result.tooSmall).toEqual([{ name: 'small-villa', slug: 'small-villa', maxGuests: 2 }]);
    expect(result.properties.map((p: { slug: string }) => p.slug)).not.toContain('small-villa');
    expect(result.notAvailable).not.toContain('small-villa');
  });

  it('keeps the stay date rules and never answers for an inactive villa', async () => {
    const { t, call, free } = await setup();
    await expect(call('find_available_villas', { checkIn: isoInDays(-3), checkOut })).resolves.toMatchObject({ ok: false });
    await expect(call('find_available_villas', { checkIn: checkOut, checkOut: checkIn })).resolves.toMatchObject({ ok: false });
    await t.run(ctx => ctx.db.patch(free, { status: 'archived' }));
    expect(await t.query(internal.bookings.calendar.availability.freeStays, { propertyIds: [free], checkIn, checkOut })).toEqual([]);
  });

  it('shows cards for the free villas only', async () => {
    const { call } = await setup();
    const result = await call('find_available_villas', { checkIn, checkOut, guests: 3 });
    const card = replyCardFromTool({ name: 'find_available_villas', args: {}, result: JSON.stringify(result) }, { siteUrl: 'https://resort.example' });
    expect(card?.kind).toBe('properties');
    expect(card?.items.map(item => item.title).sort()).toEqual(['free-villa', 'ranged-villa', 'turnover-villa']);
    expect(card?.items.find(item => item.title === 'free-villa')?.lines).toContain('Total: ฿25,500');
  });
});

describe('list_stay_add_ons', () => {
  async function seed() {
    const fixture = await setup();
    await fixture.t.run(async ctx => {
      const draft = await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', 'draft-villa')).unique();
      const add = (name: string, extra: Record<string, unknown> = {}) => ctx.db.insert('stayAddOns', {
        name, description: `${name} description`, price: 45000, currency: 'THB', chargeUnit: 'per_guest_per_morning', vatProfile: 'standard',
        noticeHours: 24, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false,
        questionPreferences: {}, status: 'active', revision: 1, createdAt: Date.now(), updatedAt: Date.now(), ...extra
      });
      await add('Breakfast');
      await add('Extra bed', { chargeUnit: 'per_night', propertyScope: 'selected', propertyIds: [fixture.free], limit: { kind: 'per_stay', max: 2 }, requiresConfirmation: true });
      await add('Draft only', { propertyScope: 'selected', propertyIds: [draft!._id] });
      await add('Old hamper', { status: 'archived', archivedAt: Date.now() });
    });
    return fixture;
  }

  it('respects villa scope and status and exposes only guest-safe fields', async () => {
    const { call } = await seed();
    const atFree = await call('list_stay_add_ons', { propertySlug: 'free-villa' });
    expect(atFree.addOns).toEqual([
      { name: 'Breakfast', description: 'Breakfast description', price: 450, currency: 'THB', chargeUnit: 'per guest per morning', noticeHours: 24, requiresConfirmation: false },
      { name: 'Extra bed', description: 'Extra bed description', price: 450, currency: 'THB', chargeUnit: 'per night', noticeHours: 24, requiresConfirmation: true, maxPerStay: 2 }
    ]);
    expect(atFree.howToAdd).toContain('cannot add these in chat');
    const atSmall = await call('list_stay_add_ons', { propertySlug: 'small-villa' });
    expect(atSmall.addOns.map((a: { name: string }) => a.name)).toEqual(['Breakfast']);
    const all = await call('list_stay_add_ons', {});
    expect(all.addOns.map((a: { name: string; onlyAtVillas?: string[] }) => [a.name, a.onlyAtVillas])).toEqual([['Breakfast', undefined], ['Extra bed', ['free-villa']]]);
    await expect(call('list_stay_add_ons', { propertySlug: 'draft-villa' })).resolves.toMatchObject({ error: 'Property not found' });
  });
});

describe('get_my_bookings money', () => {
  async function mine(extra: Record<string, unknown>) {
    const fixture = await setup();
    await fixture.t.run(ctx => insertFixture(ctx, 'bookings', {
      propertyId: fixture.free, guestName: 'Rugby', guestPhone: '66956823432', chatSessionId: fixture.sessionId, accessToken: 'mine', source: 'whatsapp',
      checkIn, checkOut, guests: 2, nights: 3, subtotal: 2000000, discountAmount: 0, total: 2000000, currency: 'THB',
      paymentStatus: 'pending', status: 'pending', createdAt: Date.now(), ...extra
    }));
    return (await fixture.call('get_my_bookings', {})).bookings[0];
  }

  it.each([
    ['unpaid', {}, { amountPaid: 0, amountOwed: 20000 }],
    ['part paid', { status: 'confirmed', paymentStatus: 'paid', amountPaid: 500000 }, { amountPaid: 5000, amountOwed: 15000 }],
    ['paid', { status: 'confirmed', paymentStatus: 'paid' }, { amountPaid: 20000, amountOwed: 0 }],
    ['refunded after cancelling', { status: 'cancelled', paymentStatus: 'refunded' }, { amountPaid: 0, amountOwed: 0, amountRefunded: 20000 }],
    ['lapsed hold', { createdAt: Date.now() - 30 * 86_400_000 }, { amountPaid: 0, amountOwed: 0 }]
  ])('states what is paid and owed: %s', async (_name, extra, money) => {
    expect(await mine(extra)).toMatchObject(money);
  });

  async function appointment(extra: Record<string, unknown>, ranged = false) {
    const fixture = await setup();
    await fixture.t.run(async ctx => {
      const rangedPrice = { minimum: 500000, maximum: 800000, deposit: 100000, conditions: 'Depends on the menu.' };
      const staffId = await ctx.db.insert('staff', { name: 'Mali', role: 'Chef', color: '#abc', status: 'active', workingHours: [], breaks: [], createdAt: Date.now(), updatedAt: Date.now() });
      const serviceId = await ctx.db.insert('services', {
        slug: 'chef', name: 'Chef dinner', category: 'Dining', description: 'Dinner', durationMin: 120, bufferMin: 0, price: 500000,
        currency: 'THB', status: 'active', staffIds: [staffId], rangedPrice, createdAt: Date.now(), updatedAt: Date.now()
      });
      const start = Date.now() + 10 * 86_400_000;
      await insertFixture(ctx, 'appointments', {
        serviceId, staffId, start, end: start + 7_200_000, blockedUntil: start + 7_200_000, guestName: 'Rugby', guestPhone: '66956823432',
        chatSessionId: fixture.sessionId, source: 'whatsapp', status: 'booked', paymentStatus: 'unpaid', price: 500000, currency: 'THB',
        confirmationCode: 'SVC-MINE', accessToken: 'svc', createdAt: Date.now(), ...extra,
        ...(ranged ? { rangeOffer: buildServiceRangeOffer({ serviceId, serviceSlug: 'chef', serviceName: 'Chef dinner', durationMin: 120, start, currency: 'THB', rangedPrice }) } : {})
      } as never);
    });
    return (await fixture.call('get_my_bookings', {})).services[0];
  }

  it('owes a fixed price with its add-ons until paid', async () => {
    expect(await appointment({ addOns: [] })).toMatchObject({ amountPaid: 0, amountOwed: 5000 });
    expect(await appointment({ paymentStatus: 'paid' })).toMatchObject({ amountPaid: 5000, amountOwed: 0 });
  });

  it('owes the deposit, then nothing until staff set the final price', async () => {
    expect(await appointment({}, true)).toMatchObject({ amountPaid: 0, amountOwed: 1000, priceNotFinal: true });
    expect(await appointment({ amountPaid: 100000 }, true)).toMatchObject({ amountPaid: 1000, amountOwed: 0, priceNotFinal: true });
    expect(await appointment({ createdAt: Date.now() - 30 * 86_400_000 }, true)).toMatchObject({ amountOwed: 0 });
  });

  it('never lists another guest', async () => {
    const { t, call, free } = await setup();
    await t.run(ctx => insertFixture(ctx, 'bookings', {
      propertyId: free, guestName: 'Other', guestPhone: '+66111111111', accessToken: 'other', source: 'web', checkIn, checkOut, guests: 2, nights: 3,
      subtotal: 2000000, discountAmount: 0, total: 2000000, currency: 'THB', paymentStatus: 'pending', status: 'pending', createdAt: Date.now()
    }));
    const result = await call('get_my_bookings', {});
    expect(result.bookings).toEqual([]);
    expect(result.services).toEqual([]);
  });
});

describe('smaller tool fixes', () => {
  const guest = { guests: 2, guestName: 'Rugby' };

  it('gives a range villa no booking link for taken dates, with the same refusal as a fixed villa', async () => {
    const { t, call, ranged } = await setup();
    const free = await call('prepare_booking', { propertySlug: 'ranged-villa', checkIn, checkOut, ...guest });
    expect(free.bookingUrl).toContain('unit=ranged-villa');
    await t.run(ctx => ctx.db.insert('availability', { propertyId: ranged, date: checkIn, status: 'blocked', source: 'manual' }));
    const taken = await call('prepare_booking', { propertySlug: 'ranged-villa', checkIn, checkOut, ...guest });
    const fixed = await call('prepare_booking', { propertySlug: 'blocked-villa', checkIn, checkOut, ...guest });
    expect(taken).toEqual(fixed);
    expect(taken).toMatchObject({ ok: false, code: 'TOOL_FAILED' });
    expect(taken.bookingUrl).toBeUndefined();
  });

  it('says what a rejected argument should look like', async () => {
    const { call } = await setup();
    expect((await call('prepare_service_booking', { action: 'delete' })).error).toBe('Invalid action: expected one of add, change, remove, review');
    expect((await call('check_service_availability', { serviceSlug: 'chef', date: checkIn, time: '7pm' })).error).toBe('Invalid time: expected HH:mm');
  });

  it('says that a service date is in the past instead of "no times that day"', async () => {
    const { call } = await setup();
    const past = await call('check_service_availability', { serviceSlug: 'chef', date: '2020-02-20' });
    expect(past).toMatchObject({ code: 'TOOL_FAILED', error: expect.stringMatching(/^2020-02-20 is in the past\. Today is \d{4}-\d\d-\d\d\./) });
  });
});

describe('AI eval helpers', () => {
  it('times a turn, counts its AI rounds and releases what the conversation booked', async () => {
    const { t, free } = await setup();
    vi.stubEnv('CONVEX_CLOUD_URL', 'http://127.0.0.1:3210');
    vi.stubEnv('AI_API_KEY', 'test-key');
    const reply = (message: Record<string, unknown>) => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message }] }));
    const responses = [
      reply({ content: null, tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'list_properties', arguments: '{}' } }] }),
      reply({ content: 'Here are the villas. [[ANSWERED]]' })
    ];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()!));
    try {
      const sessionId = await t.mutation(internal.maintenance.chatEval.createSession, { channel: 'whatsapp', visitorPhone: '66800000001' });
      const turn = await t.action(internal.maintenance.chatEval.messagingTurn, { sessionId, userMessage: 'Which villas do you have?' });
      expect(turn.modelRequests).toBe(2);
      expect(turn.ms).toBeGreaterThanOrEqual(0);
      const bookingId = await t.run(ctx => insertFixture(ctx, 'bookings', {
        propertyId: free, guestName: 'Eval', guestPhone: '66800000001', chatSessionId: sessionId, accessToken: 'eval', source: 'whatsapp',
        checkIn, checkOut, guests: 2, nights: 3, subtotal: 2000000, discountAmount: 0, total: 2000000, currency: 'THB',
        paymentStatus: 'pending', status: 'pending', createdAt: Date.now()
      }));
      await t.mutation(internal.maintenance.chatEval.releaseSession, { sessionId });
      expect((await t.run(ctx => ctx.db.get(bookingId)))?.status).toBe('cancelled');
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
