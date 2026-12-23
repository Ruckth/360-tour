// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createHarness } from './testing/harness';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

/* Ask AI task: block one villa's dates, with Undo and redo. */

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };
const changes = api.concierge.staffTasks.changes;
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });
const clash = (code: string, from: string, to: string) => expect.objectContaining({ data: expect.objectContaining({ code, from, to }) });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 21, 5)); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const villa = await t.run(ctx => ctx.db.insert('properties', {
    name: 'Villa Sala', slug: 'sala', tagline: '', description: '', area: 120, pricePerNight: 1000, currency: 'THB', maxGuests: 4,
    bedrooms: 2, bathrooms: 2, images: [], directDiscountPercent: 0, amenities: [], tourRoomIds: [], status: 'active',
  }));
  return { t, owner, villa };
}
type Fx = Awaited<ReturnType<typeof setup>>;
type Over = { first_night?: string; last_night?: string; reason?: string };

const prepare = (fx: Fx, over: Over = {}) => fx.owner.mutation(changes.prepare, {
  request: { kind: 'block_villa_dates', args: { villa_id: fx.villa, first_night: '2027-01-03', last_night: '2027-01-05', reason: 'Owner stay', ...over } },
});

async function confirmed(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  expect(await fx.owner.mutation(changes.confirm, { changeId })).toMatchObject({ status: 'confirmed' });
}

async function undo(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  const card = await fx.owner.mutation(changes.prepareUndo, { changeId });
  await confirmed(fx, card.changeId);
  return card;
}

const blocks = (fx: Fx) => fx.t.run(async ctx => (await ctx.db.query('dateBlocks').collect()).map(({ start, end, reason }) => ({ start, end, reason })));
const heldNights = (fx: Fx) => fx.t.run(async ctx => (await ctx.db.query('availability').collect()).map(row => row.date).sort());

const addStay = (fx: Fx, checkIn: string, checkOut: string, status: 'confirmed' | 'cancelled' | 'pending' = 'confirmed') => fx.t.run(ctx => ctx.db.insert('bookings', {
  propertyId: fx.villa, guestName: 'Secret Guest', guestPhone: '0812345678', guestPhoneDigits: '0812345678', guestEmail: 'secret@example.org',
  checkIn, checkOut, guests: 2, nights: 2, subtotal: 60000, discountAmount: 0, total: 60000, amountPaid: 0, amountRefunded: 0,
  currency: 'THB', paymentStatus: 'pending', confirmationCode: 'STAY', accessToken: 'test-only', status, createdAt: Date.now(),
}));

describe('Ask AI: block villa dates', () => {
  it('shows the nights, blocks them, and Undo and redo take them off and put them back', async () => {
    const fx = await setup();
    const card = await prepare(fx);
    expect(card.card.rows).toEqual([
      { label: 'blockVilla', value: { type: 'text', text: 'Villa Sala' } },
      { label: 'firstNight', value: { type: 'date', date: '2027-01-03' } },
      { label: 'lastNight', value: { type: 'date', date: '2027-01-05' } },
      { label: 'openAgain', value: { type: 'date', date: '2027-01-06' } },
      { label: 'nightsBlocked', value: { type: 'count', count: 3 } },
      { label: 'reason', value: { type: 'text', text: 'Owner stay' } },
    ]);
    expect(await blocks(fx)).toEqual([]);
    await confirmed(fx, card.changeId);
    expect(await blocks(fx)).toEqual([{ start: '2027-01-03', end: '2027-01-06', reason: 'Owner stay' }]);
    expect(await heldNights(fx)).toEqual(['2027-01-03', '2027-01-04', '2027-01-05']);

    const undone = await undo(fx, card.changeId);
    expect(await blocks(fx)).toEqual([]);
    expect(await heldNights(fx)).toEqual([]);
    const redone = await undo(fx, undone.changeId);
    expect(await blocks(fx)).toHaveLength(1);
    expect(await heldNights(fx)).toHaveLength(3);
    await undo(fx, redone.changeId);
    expect(await blocks(fx)).toEqual([]);
  });

  it('refuses nights taken by a stay, a block or an imported calendar, naming which', async () => {
    const fx = await setup();
    await addStay(fx, '2027-01-04', '2027-01-07');
    await expect(prepare(fx)).rejects.toEqual(clash('dates_have_stay', '2027-01-04', '2027-01-06'));
    await expect(prepare(fx)).rejects.toThrow('a booked stay');
    // The checkout day is free, and a cancelled stay holds nothing.
    await addStay(fx, '2027-02-01', '2027-02-05', 'cancelled');
    await expect(prepare(fx, { first_night: '2027-01-07', last_night: '2027-01-07' })).resolves.toBeDefined();
    await expect(prepare(fx, { first_night: '2027-02-02', last_night: '2027-02-02' })).resolves.toBeDefined();

    const first = await prepare(fx, { first_night: '2027-03-01', last_night: '2027-03-03' });
    await confirmed(fx, first.changeId);
    await expect(prepare(fx, { first_night: '2027-03-03', last_night: '2027-03-09' })).rejects.toEqual(clash('dates_have_block', '2027-03-01', '2027-03-03'));
    await fx.t.run(async ctx => {
      const icalSourceId = await ctx.db.insert('icalSources', { propertyId: fx.villa, platform: 'airbnb', icalUrl: 'https://example.org/c.ics' });
      await ctx.db.insert('availability', { propertyId: fx.villa, date: '2027-04-02', status: 'booked', source: 'airbnb', icalSourceId });
    });
    await expect(prepare(fx, { first_night: '2027-04-01', last_night: '2027-04-03' })).rejects.toEqual(clash('dates_have_import', '2027-04-02', '2027-04-02'));
    await expect(prepare(fx, { first_night: '2027-05-03', last_night: '2027-05-01' })).rejects.toEqual(refusal('invalid_date_range'));
  });

  it('is stale at Confirm once the nights are taken', async () => {
    const fx = await setup();
    const card = await prepare(fx);
    await addStay(fx, '2027-01-03', '2027-01-04');
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'dates_have_stay' });
    expect(await blocks(fx)).toEqual([]);
  });

  it('refuses Undo once the block was edited or removed', async () => {
    const fx = await setup();
    const card = await prepare(fx);
    await confirmed(fx, card.changeId);
    const block = await fx.t.run(async ctx => (await ctx.db.query('dateBlocks').first())!);
    const pending = await fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    await fx.owner.mutation(api.bookings.calendar.updateDateBlock.updateDateBlock, {
      blockId: block._id, propertyId: fx.villa, start: block.start, end: block.end, reason: 'Repairs',
    });
    expect(await fx.owner.mutation(changes.confirm, { changeId: pending.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));
    expect(await blocks(fx)).toHaveLength(1);
    await fx.owner.mutation(api.bookings.calendar.removeDateBlock.removeDateBlock, { blockId: block._id });
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));
  });

  it('says when the range is longer than a year', async () => {
    await expect(prepare(await setup(), { first_night: '2027-02-01', last_night: '2028-02-01' })).rejects.toEqual(refusal('range_too_long'));
  });

  it('is for owners only', async () => {
    const fx = await setup();
    await fx.t.run(async ctx => {
      const branchId = await seedTestBranch(ctx);
      await ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'system:test' });
    });
    await expect(prepare({ ...fx, owner: fx.t.withIdentity(MANAGER) as Fx['owner'] })).rejects.toThrow('Not authorized');
  });

  it('shows the AI villas, stays and blocks, with no guest or contact', async () => {
    const fx = await setup();
    await addStay(fx, '2027-01-10', '2027-01-12');
    // A guest at checkout holds these nights before anything is paid.
    const pending = await addStay(fx, '2027-01-20', '2027-01-22', 'pending');
    await fx.t.run(async ctx => { for (const date of ['2027-01-20', '2027-01-21']) await ctx.db.insert('availability', { propertyId: fx.villa, date, status: 'booked', source: 'direct', bookingId: pending }); });
    const card = await prepare(fx, { reason: 'Owner stay' });
    await confirmed(fx, card.changeId);
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const threadId = await fx.t.run(ctx => ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Dates', createdAt: Date.now(), updatedAt: Date.now() }));
    const answer = await fx.t.query(internal.concierge.staffAssistantTurn.readTool, { threadId, name: 'find_villa_calendar', args: {} });
    expect(JSON.parse(answer)).toEqual({
      from: '2026-12-21', to: '2027-02-18', more_villas: false,
      villas: [{
        villa_id: fx.villa, name: 'Villa Sala', stays: [{ first_night: '2027-01-10', last_night: '2027-01-11' }],
        blocks: [{ first_night: '2027-01-03', last_night: '2027-01-05' }], imported_nights: [], other_taken_nights: ['2027-01-20', '2027-01-21'],
      }],
    });
    for (const secret of ['Secret', '0812345678', '@', 'STAY', 'test-only']) expect(answer).not.toContain(secret);
  });
});
