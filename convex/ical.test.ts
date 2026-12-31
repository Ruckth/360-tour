import { asTestOwner } from './testing/staff.test-support';
import { addTestDateBlock } from './testing/dateBlocks.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { handleIcalExport } from './bookings/calendar/icalExport';
import type { Id } from './_generated/dataModel';
import { nightRuns } from './shared/siteStays';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
// Calendars are read a year ahead, so the stays below are close enough to "today".
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2029-12-20T05:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });
/** Starts a sync (takes its ticket) and applies the nights `dates`, as the sync action does after fetching. */
async function applyFeed(t: ReturnType<typeof convexTest>, sourceId: Id<'icalSources'>, dates: string[]) {
  const started = await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId });
  if (!started) throw new Error('Calendar not found');
  return await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: started.ticket, stays: nightRuns(dates) });
}

it('keeps OTA sources separate and preserves other blocked dates when one is removed', async () => {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  const propertyId = await t.run(async ctx => await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  const airbnb = await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId, platform: 'airbnb', icalUrl: 'https://example.com/airbnb.ics' });
  const booking = await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId, platform: 'booking_com', icalUrl: 'https://example.com/booking.ics' });
  await applyFeed(t, airbnb, ['2030-01-01', '2030-01-02']);
  await applyFeed(t, booking, ['2030-01-02', '2030-01-03']);
  expect(await t.query(api.bookings.calendar.availability.getBlockedDates, { propertyId, startDate: '2030-01-01', endDate: '2030-01-03' })).toContain('2030-01-02');
  // Removing keeps its nights closed until staff open them.
  expect(await admin.mutation(api.bookings.calendar.ical.removeSource, { sourceId: airbnb })).toEqual({ closedNights: 2 });
  expect(await t.run(async ctx => (await ctx.db.query('availability').collect()).length)).toBe(4);
  await admin.mutation(api.bookings.calendar.siteStays.openRemoved, { sourceId: airbnb });
  const remaining = await t.run(async ctx => await ctx.db.query('availability').collect());
  expect(remaining.map(row => row.date).sort()).toEqual(['2030-01-02', '2030-01-03']);
  expect(remaining.every(row => row.icalSourceId === booking)).toBe(true);
});

it('exports future bookings even when more than 500 past bookings exist', async () => {
  const t = convexTest(schema, modules);
  const futureCheckIn = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const futureCheckOut = new Date(Date.now() + 33 * 86_400_000).toISOString().slice(0, 10);
  const { futureId } = await t.run(async ctx => {
    const propertyId = await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active', icalExportToken: 'export-token' });
    const base = { propertyId, guestName: 'Guest', guestPhone: '123', guests: 2, nights: 2, subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB', paymentStatus: 'paid' as const, status: 'confirmed' as const, createdAt: Date.now() };
    for (let i = 0; i < 501; i++) await insertFixture(ctx, 'bookings', { ...base, checkIn: '2020-01-01', checkOut: '2020-01-03' });
    const futureId = await insertFixture(ctx, 'bookings', { ...base, checkIn: futureCheckIn, checkOut: futureCheckOut });
    return { futureId };
  });
  const exported = await t.query(internal.bookings.calendar.ical.getExport, { token: 'export-token' });
  expect(exported?.bookings).toEqual([{ id: futureId, start: futureCheckIn, end: futureCheckOut }]);
});

it('exports from the resort day the feed sends, so one answer serves every booking site that day', async () => {
  const t = convexTest(schema, modules);
  const stay = await t.run(async ctx => {
    const propertyId = await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active', icalExportToken: 'export-token' });
    return await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '123', guests: 2, nights: 2, subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now(), checkIn: '2030-01-10', checkOut: '2030-01-12' });
  });
  const from = async (day?: string) => (await t.query(internal.bookings.calendar.ical.getExport, { token: 'export-token', ...(day ? { from: day } : {}) }))?.bookings.map(row => row.id);
  expect(await from('2030-01-12')).toEqual([stay]);
  expect(await from('2030-01-13')).toEqual([]);

  // Just past midnight at the resort, still the day before in UTC.
  vi.useFakeTimers({ now: Date.parse('2030-01-13T00:30:00+07:00'), toFake: ['Date'] });
  try {
    const runQuery = vi.fn((_query: unknown, args: { token: string; from?: string }) => t.query(internal.bookings.calendar.ical.getExport, args));
    const response = await handleIcalExport({ runQuery } as unknown as Parameters<typeof handleIcalExport>[0], new Request('https://resort.example/ical/export?token=export-token'));
    expect(runQuery.mock.calls.map(([, args]) => args)).toEqual([{ token: 'export-token', from: '2030-01-13' }]);
    expect(await response.text()).not.toContain('BEGIN:VEVENT');
    // An export still running during a deploy sends no day, and gets the same answer.
    expect(await from()).toEqual([]);
  } finally { vi.useRealTimers(); }
});

async function sourceSetup() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  const propertyId = await t.run(async ctx => await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  const sourceId = await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId, platform: 'airbnb', icalUrl: 'https://example.com/airbnb.ics' });
  return { t, admin, sourceId };
}

it('edits a source and relabels its imported nights', async () => {
  const { t, admin, sourceId } = await sourceSetup();
  await applyFeed(t, sourceId, ['2030-01-01']);
  await admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'agoda', icalUrl: 'https://example.com/agoda.ics' });
  const source = await t.run(async ctx => await ctx.db.get(sourceId));
  expect(source).toMatchObject({ platform: 'agoda', icalUrl: 'https://example.com/agoda.ics' });
  expect(source?.lastSyncedAt).toBeUndefined();
  expect((await t.run(async ctx => await ctx.db.query('availability').collect())).map(row => row.source)).toEqual(['agoda']);
  await expect(admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'agoda', icalUrl: 'http://127.0.0.1/x.ics' })).rejects.toThrow();
  await expect(t.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'airbnb', icalUrl: 'https://example.com/a.ics' })).rejects.toThrow();
});

it('ignores a fetched feed after its source URL changes', async () => {
  const { t, admin, sourceId } = await sourceSetup();
  await applyFeed(t, sourceId, ['2030-01-01']);
  const inFlight = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
  await admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'airbnb', icalUrl: 'https://example.com/new.ics' });
  expect(await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: inFlight.ticket, stays: nightRuns(['2030-01-02']) })).toBeNull();
  expect((await t.run(ctx => ctx.db.get(sourceId)))?.lastSyncedAt).toBeUndefined();
  expect((await t.run(ctx => ctx.db.query('availability').collect())).map(row => row.date)).toEqual(['2030-01-01']);
});

it('syncs one source on demand and reports the result', async () => {
  const { t, admin, sourceId } = await sourceSetup();
  const start = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
  const end = new Date(Date.now() + 12 * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '');
  const feed = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${start}\r\nDTEND;VALUE=DATE:${end}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(feed, { status: 200 })));
  expect(await admin.action(api.bookings.calendar.ical.syncSource, { sourceId })).toEqual({ ok: true, blockedNights: 2, conflicts: 0 });
  expect(await t.run(async ctx => (await ctx.db.query('availability').collect()).length)).toBe(2);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
  expect(await admin.action(api.bookings.calendar.ical.syncSource, { sourceId })).toEqual({ ok: false, error: 'The other site did not answer. We try again every 30 minutes.' });
  expect((await t.run(async ctx => await ctx.db.get(sourceId)))?.lastSyncError).toBe('The other site did not answer. We try again every 30 minutes.');
  await expect(t.action(api.bookings.calendar.ical.syncSource, { sourceId })).rejects.toThrow();
  vi.unstubAllGlobals();
});

describe('sync tickets', () => {
  const urlA = 'https://example.com/airbnb.ics';
  const urlB = 'https://example.com/b.ics';
  const rows = async (t: ReturnType<typeof convexTest>) => (await t.run(ctx => ctx.db.query('availability').collect())).map(row => row.date).sort();

  it('drops a feed fetched from URL A after the URL went A -> B -> A', async () => {
    const { t, admin, sourceId } = await sourceSetup();
    const fetchedA = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
    expect(fetchedA.icalUrl).toBe(urlA);
    await admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'airbnb', icalUrl: urlB });
    await admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'airbnb', icalUrl: urlA });
    expect(await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: fetchedA.ticket, stays: nightRuns(['2030-01-01']) })).toBeNull();
    await t.mutation(internal.bookings.calendar.ical.recordSyncError, { sourceId, ticket: fetchedA.ticket, message: 'old failure' });
    expect(await rows(t)).toEqual([]);
    expect((await t.run(ctx => ctx.db.get(sourceId)))?.lastSyncError).toBeUndefined();
  });

  it('lets only the newest of two overlapping syncs write, whatever order they finish in', async () => {
    const { t, sourceId } = await sourceSetup();
    const first = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
    const second = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
    // The newer sync lands first; the older result and the older error are both stale.
    expect(await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: second.ticket, stays: nightRuns(['2030-02-01']) })).toMatchObject({ blockedNights: 1 });
    expect(await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: first.ticket, stays: nightRuns(['2030-01-01']) })).toBeNull();
    await t.mutation(internal.bookings.calendar.ical.recordSyncError, { sourceId, ticket: first.ticket, message: 'timeout' });
    const source = await t.run(ctx => ctx.db.get(sourceId));
    expect(source?.lastSyncError).toBeUndefined();
    expect(source?.lastSyncedAt).toBeTypeOf('number');
    expect(await rows(t)).toEqual(['2030-02-01']);

    // The other order: the older sync finishes first but a newer one had already started.
    const third = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
    const fourth = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
    expect(await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: third.ticket, stays: nightRuns(['2030-03-01']) })).toBeNull();
    await t.mutation(internal.bookings.calendar.ical.recordSyncError, { sourceId, ticket: fourth.ticket, message: 'Feed returned 500' });
    expect((await t.run(ctx => ctx.db.get(sourceId)))?.lastSyncError).toBe('Feed returned 500');
    expect(await rows(t)).toEqual(['2030-02-01']);
  });

  it('keeps a platform change safe for a sync in flight', async () => {
    const { t, admin, sourceId } = await sourceSetup();
    const inFlight = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
    await admin.mutation(api.bookings.calendar.ical.updateSource, { sourceId, platform: 'agoda', icalUrl: urlA });
    // Same URL, so the fetched feed still applies, labelled with the current platform.
    await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: inFlight.ticket, stays: nightRuns(['2030-04-01']) });
    expect((await t.run(ctx => ctx.db.query('availability').collect())).map(row => row.source)).toEqual(['agoda']);
  });

  it('never writes for a feed removed while its sync was fetching', async () => {
    vi.useFakeTimers();
    try {
      const { t, admin, sourceId } = await sourceSetup();
      const inFlight = (await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId }))!;
      await admin.mutation(api.bookings.calendar.ical.removeSource, { sourceId });
      expect(await t.mutation(internal.bookings.calendar.ical.beginSync, { sourceId })).toBeNull();
      expect(await t.mutation(internal.bookings.calendar.ical.applySource, { sourceId, ticket: inFlight.ticket, stays: nightRuns(['2030-05-01']) })).toBeNull();
      await t.mutation(internal.bookings.calendar.ical.recordSyncError, { sourceId, ticket: inFlight.ticket, message: 'late' });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await t.run(ctx => ctx.db.get(sourceId))).toBeNull();
      expect(await rows(t)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('keeps existing OTA nights when a 200 response holds a truncated calendar', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01T12:00:00Z'));
  try {
    const { t, admin, sourceId } = await sourceSetup();
    const source = await t.run(async ctx => await ctx.db.get(sourceId));
    const otherSource = await admin.mutation(api.bookings.calendar.ical.addSource, { propertyId: source!.propertyId, platform: 'booking_com', icalUrl: 'https://example.com/booking.ics' });
    await applyFeed(t, sourceId, ['2030-01-10', '2030-01-11']);
    await applyFeed(t, otherSource, ['2030-01-20']);
    const rows = async () => (await t.run(async ctx => await ctx.db.query('availability').collect())).map(r => `${r.date}:${r.icalSourceId === sourceId ? 'a' : 'b'}`).sort();
    const before = await rows();
    const respond = (body: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })));

    respond('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20300110\r\nDTEND;VALUE=DATE:20300112\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20300115\r\n');
    const truncated = await admin.action(api.bookings.calendar.ical.syncSource, { sourceId });
    expect(truncated).toMatchObject({ ok: false, error: expect.stringContaining('arrived incomplete') });
    expect(await rows()).toEqual(before);
    expect((await t.run(async ctx => await ctx.db.get(sourceId)))?.lastSyncError).toContain('nothing was changed');

    respond('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
    // A blank calendar is no reason to open what was sold there.
    expect(await admin.action(api.bookings.calendar.ical.syncSource, { sourceId })).toEqual({ ok: true, blockedNights: 2, conflicts: 0 });
    expect(await rows()).toEqual(before);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe('OTA nights that overlap a host block or direct booking', () => {
  const night = { checkIn: '2030-01-10', checkOut: '2030-01-11' };
  async function conflictSetup() {
    const { t, admin, sourceId } = await sourceSetup();
    const propertyId = (await t.run(async ctx => await ctx.db.get(sourceId)))!.propertyId;
    const free = (range: { checkIn: string; checkOut: string }) => t.query(api.bookings.calendar.availability.isAvailable, { propertyId, ...range });
    return { t, admin, sourceId, propertyId, free };
  }

  it('stay blocked after the host block is removed, and free only once staff open the nights of the removed feed', async () => {
    const { t, admin, sourceId, propertyId, free } = await conflictSetup();
    const blockId = await addTestDateBlock(admin, { propertyId, start: '2030-01-10', end: '2030-01-11', reason: 'Owner stay' });
    expect(await applyFeed(t, sourceId, ['2030-01-10'])).toMatchObject({ blockedNights: 1, conflicts: 1 });
    // Every later sync keeps reporting the overlap.
    expect(await applyFeed(t, sourceId, ['2030-01-10'])).toMatchObject({ blockedNights: 1, conflicts: 1 });
    expect((await admin.query(api.bookings.calendar.siteStays.today, {})).clashes).toMatchObject([{ start: '2030-01-10', end: '2030-01-11', others: [{ kind: 'block', name: 'Owner stay' }] }]);

    await admin.mutation(api.bookings.calendar.removeDateBlock.removeDateBlock, { blockId });
    expect(await free(night)).toBe(false);
    expect(await applyFeed(t, sourceId, ['2030-01-10'])).toMatchObject({ blockedNights: 1, conflicts: 0 });

    await admin.mutation(api.bookings.calendar.ical.removeSource, { sourceId });
    expect(await free(night)).toBe(false);
    await admin.mutation(api.bookings.calendar.siteStays.openRemoved, { sourceId });
    expect(await free(night)).toBe(true);
  });

  it('lets a host block that held the night be edited, but not extended onto other OTA nights', async () => {
    const { t, admin, sourceId, propertyId, free } = await conflictSetup();
    const blockId = await addTestDateBlock(admin, { propertyId, start: '2030-01-09', end: '2030-01-11', reason: 'Owner stay' });
    await applyFeed(t, sourceId, ['2030-01-10', '2030-01-12']);
    await admin.mutation(api.bookings.calendar.updateDateBlock.updateDateBlock, { blockId, propertyId, start: '2030-01-10', end: '2030-01-11', reason: 'Owner stay, shortened' });
    await expect(admin.mutation(api.bookings.calendar.updateDateBlock.updateDateBlock, { blockId, propertyId, start: '2030-01-10', end: '2030-01-13', reason: 'Longer' }))
      .rejects.toThrow('2030-01-12 is already booked or blocked.');
    await expect(addTestDateBlock(admin, { propertyId, start: '2030-01-12', end: '2030-01-13', reason: 'New' })).rejects.toThrow();
    await admin.mutation(api.bookings.calendar.removeDateBlock.removeDateBlock, { blockId });
    expect(await free(night)).toBe(false);
    expect(await free({ checkIn: '2030-01-09', checkOut: '2030-01-10' })).toBe(true);
  });

  it.each(['confirmed', 'pending'] as const)('stay blocked after a %s direct booking is cancelled, while the booking stays editable', async status => {
    const { t, admin, sourceId, free } = await conflictSetup();
    const stay = { propertySlug: 'villa', guestName: 'Guest', guestPhone: '66911111111', guests: 2, ...night };
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, confirmed: true });
    if (status === 'pending') await t.run(ctx => ctx.db.patch(bookingId, { status, source: 'web' }));
    expect(await applyFeed(t, sourceId, ['2030-01-10', '2030-01-11'])).toMatchObject({ blockedNights: 2, conflicts: 1 });

    const propertyId = (await t.run(async ctx => await ctx.db.get(bookingId)))!.propertyId;
    const edit = { bookingId, propertyId, guestName: 'Guest Renamed', guestPhone: stay.guestPhone, guests: 1, ...night };
    await admin.mutation(api.bookings.commands.editBooking.editBooking, edit);
    await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, { ...edit, checkOut: '2030-01-12' }))
      .rejects.toThrow('Some of these dates are blocked');
    await expect(admin.mutation(api.bookings.commands.createBooking.createBooking, { ...stay, guestName: 'Other', checkIn: '2030-01-11', checkOut: '2030-01-12', confirmed: true }))
      .rejects.toThrow();

    await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' });
    expect(await free(night)).toBe(false);
    await admin.mutation(api.bookings.calendar.ical.removeSource, { sourceId });
    expect(await free(night)).toBe(false);
    await admin.mutation(api.bookings.calendar.siteStays.openRemoved, { sourceId });
    expect(await free(night)).toBe(true);
  });
});
