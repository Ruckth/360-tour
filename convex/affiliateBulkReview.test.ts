// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { UNLINKED_REVIEW } from './marketing/affiliateCredits';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';

/*
 * Affiliates › Review in bulk (owner decision D4): credits with the same flag decided together, each
 * through the single path's checks, with a batch Undo; the "needs a decision" count; and a partner
 * that starts active.
 */
const modules = import.meta.glob('./**/*.ts');
const START = Date.parse('2026-11-07T10:00:00Z');
const last = <T,>(list: T[]) => list[list.length - 1];
let clock = START;

beforeEach(() => {
  clock = START;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubEnv('SITE_URL', 'https://example.com');
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  const campaignId = await admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  const partner = async (slug: string) => {
    const id = await admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: slug, slug, campaignId, contactEmail: `${slug}@example.com`, active: true });
    await t.run(ctx => ctx.db.patch(id, { partnerType: 'desk' }));
    return id;
  };
  let bookings = 0;
  /** A ฿2,000 two-night stay in its own villa; `slug` claims a partner by typing their link name (a review flag). */
  const book = async (slug?: string) => {
    bookings += 1;
    await t.run(ctx => ctx.db.insert('properties', {
      slug: `villa-${bookings}`, name: 'Villa', tagline: '', description: '', pricePerNight: 100_000, currency: 'THB', maxGuests: 4,
      bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    }));
    const { bookingId } = await t.mutation(api.bookings.bookings.create, {
      propertySlug: `villa-${bookings}`, guestName: 'Guest', guestEmail: `guest${bookings}@example.com`, guestPhone: '+66811112222',
      checkIn: '2026-11-10', checkOut: '2026-11-12', guests: 2, ...(slug ? { marketing: { slug } } : {}),
    });
    const booking = (await t.run(ctx => ctx.db.get(bookingId)))!;
    await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
      bookingId, expectedRevision: booking.revision ?? 0, expectedAmount: booking.total - (booking.amountPaid ?? 0), method: 'cash', idempotencyKey: `payment-${bookingId}`,
    });
    return bookingId;
  };
  const credit = (bookingId: Id<'bookings'>) =>
    t.run(async ctx => (await ctx.db.query('affiliateCredits').withIndex('by_sourceKey', q => q.eq('sourceKey', `booking:${bookingId}`)).unique())!);
  const changes = (creditId: Id<'affiliateCredits'>) =>
    t.run(async ctx => (await ctx.db.query('affiliateCreditChanges').take(100)).filter(change => change.creditId === creditId).map(change => [change.kind, change.actor, change.reason ?? null]));
  const items = async (...ids: Id<'bookings'>[]) => Promise.all(ids.map(async id => {
    const row = await credit(id);
    return { creditId: row._id, expectedRevision: row.revision };
  }));
  const lines = (creditId: Id<'affiliateCredits'>) =>
    t.run(async ctx => (await ctx.db.query('referralLedger').withIndex('by_creditId', q => q.eq('creditId', creditId)).take(20)).map(line => [line.kind, line.amount, line.note ?? null]));
  /** Money a release would have written: an earn line for the credit's partner. */
  const earn = (bookingId: Id<'bookings'>, amount: number) => t.run(async ctx => {
    const row = (await ctx.db.query('affiliateCredits').withIndex('by_sourceKey', q => q.eq('sourceKey', `booking:${bookingId}`)).unique())!;
    await ctx.db.insert('referralLedger', {
      creditId: row._id, payeeKind: 'partner', affiliateId: row.affiliateId!, kind: 'earn', amount, programVersion: row.programVersion!, createdAt: clock, actor: 'system:release',
    });
  });
  return { t, admin, campaignId, partner, book, credit, changes, items, lines, earn };
}

describe('Review in bulk', () => {
  it('decides same-flag credits through the single path, with one reason, and the batch Undo puts them back', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const first = await s.book('r/anna');
    const second = await s.book('r/anna');
    for (const id of [first, second]) expect(await s.credit(id)).toMatchObject({ stage: 'review', state: 'pending', snapshot: { flags: ['referral_claimed_slug'] } });
    expect(await s.admin.query(api.marketing.affiliateOverview.needsDecision, {})).toEqual({ count: 2, more: false });

    const result = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items: await s.items(first, second), group: 'referral_claimed_slug', decision: 'approved', reason: '  Agreed with the partner ',
    });
    expect(result.failed).toEqual([]);
    expect(result.done).toHaveLength(2);
    for (const id of [first, second]) {
      const row = await s.credit(id);
      // The frozen pick, as "Allow credit" on one row would.
      expect(row).toMatchObject({ stage: 'tracked', state: 'approved', payee: { kind: 'partner', affiliateId: anna }, reason: 'Agreed with the partner' });
      expect(result.done).toContainEqual({ creditId: row._id, expectedRevision: row.revision });
      expect(last(await s.changes(row._id))).toEqual(['reviewed', 'admin@example.com', 'Agreed with the partner']);
    }
    expect(await s.admin.query(api.marketing.affiliateOverview.needsDecision, {})).toEqual({ count: 0, more: false });

    // Undo: back to Review, pending, with the same pick, and nothing on hold.
    const undone = await s.admin.mutation(api.marketing.commands.decideCredits.undoDecisions, { items: result.done });
    expect(undone.failed).toEqual([]);
    for (const id of [first, second]) {
      const row = await s.credit(id);
      expect(row).toMatchObject({ stage: 'review', state: 'pending', approvedNet: 0, payee: { kind: 'partner', affiliateId: anna }, affiliateId: anna });
      expect(row.reason).toBeUndefined();
      expect(row.releaseAt).toBeUndefined();
      expect(last(await s.changes(row._id))).toEqual(['reopened', 'admin@example.com', 'Undo']);
    }
    // Rejected together, then undone together.
    const rejected = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items: await s.items(first, second), group: 'referral_claimed_slug', decision: 'rejected', reason: 'Booked on their own',
    });
    expect((await s.credit(first))).toMatchObject({ stage: 'void', state: 'rejected', expected: 0 });
    await s.admin.mutation(api.marketing.commands.decideCredits.undoDecisions, { items: rejected.done });
    expect((await s.credit(first))).toMatchObject({ stage: 'review', state: 'pending' });
    // An Undo after the credit moved on (a later decision) changes nothing.
    const again = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items: await s.items(first), group: 'referral_claimed_slug', decision: 'approved', reason: 'Checked the booking',
    });
    const stale = await s.admin.mutation(api.marketing.commands.decideCredits.undoDecisions, { items: rejected.done.filter(item => item.creditId === again.done[0]!.creditId) });
    expect(stale).toMatchObject({ done: [], failed: [{ message: 'Credit changed; refresh before changing it' }] });
    expect(await s.credit(first)).toMatchObject({ stage: 'tracked', state: 'approved' });
  });

  it('keeps each credit all-or-nothing: a stale or other-flag credit fails alone and the rest go through', async () => {
    const s = await setup();
    await s.partner('anna');
    const [first, second, third] = [await s.book('r/anna'), await s.book('r/anna'), await s.book('r/anna')];
    const items = await s.items(first, second, third);
    // Someone else decides the second one first.
    const before = await s.credit(second);
    await s.admin.mutation(api.marketing.commands.reviewCredit.reviewCredit, { creditId: before._id, expectedRevision: before.revision, decision: 'rejected', reason: 'Not ours' });
    // The third shows another flag now (a possible self-invite).
    const third0 = await s.credit(third);
    await s.t.run(ctx => ctx.db.patch(third0._id, { snapshot: { ...third0.snapshot, flags: ['self_referral'] } }));

    const result = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items, group: 'referral_claimed_slug', decision: 'approved', reason: 'Checked the booking',
    });
    expect(result.done.map(item => item.creditId)).toEqual([items[0]!.creditId]);
    expect(result.failed).toEqual([
      { creditId: items[1]!.creditId, message: 'Credit changed; refresh before reviewing' },
      { creditId: items[2]!.creditId, message: 'Only credits with the same flag can be decided together' },
    ]);
    expect(await s.credit(first)).toMatchObject({ stage: 'tracked', state: 'approved' });
    expect(await s.credit(second)).toMatchObject({ stage: 'void', state: 'rejected', reason: 'Not ours' });
    expect(await s.credit(third)).toMatchObject({ stage: 'review', state: 'pending', revision: third0.revision });
    // The single path's own checks still hold in a batch: a credit whose sale changed is refused.
    const fourth = await s.book('r/anna');
    const row = await s.credit(fourth);
    await s.t.run(ctx => ctx.db.patch(row._id, { eligibleNet: row.eligibleNet + 1 }));
    const changed = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items: await s.items(fourth), group: 'referral_claimed_slug', decision: 'approved', reason: 'Checked the booking',
    });
    expect(changed.failed).toEqual([{ creditId: row._id, message: 'Sale changed; refresh the credit before reviewing' }]);
  });

  it('keeps a credit whose money already moved out of a batch, approving or rejecting, and writes no line', async () => {
    const s = await setup();
    await s.partner('anna');
    const [earned, completed, unlinked, twoFlags, clean] = [await s.book('r/anna'), await s.book('r/anna'), await s.book('r/anna'), await s.book('r/anna'), await s.book('r/anna')];
    // Back in Review after it earned: its earn line stays.
    await s.earn(earned, 5_000);
    // Back in Review after it completed (it was on hold).
    const done = await s.credit(completed);
    await s.t.run(ctx => ctx.db.patch(done._id, { completedAt: clock - 1_000, releaseAt: clock + 1_000 }));
    // Back in Review because a paid order row moved money between its sale and another, then reopened.
    const moved = await s.credit(unlinked);
    await s.t.run(async ctx => {
      await ctx.db.insert('affiliateCreditChanges', {
        creditId: moved._id, revision: moved.revision, actor: 'system:affiliate', kind: 'review_required', reason: UNLINKED_REVIEW,
        state: 'pending', eligibleNet: moved.eligibleNet, approvedNet: 0, recordedAt: clock,
      });
      await ctx.db.insert('affiliateCreditChanges', {
        creditId: moved._id, revision: moved.revision + 1, actor: 'admin@example.com', kind: 'reopened', reason: 'Undo',
        state: 'pending', eligibleNet: moved.eligibleNet, approvedNet: 0, recordedAt: clock + 1,
      });
    });
    // Two reasons: a typed link name and a busy device.
    const both = await s.credit(twoFlags);
    await s.t.run(ctx => ctx.db.patch(both._id, { snapshot: { ...both.snapshot, flags: ['referral_claimed_slug', 'device_limit'] } }));

    const listed = (await s.admin.query(api.marketing.referralLedger.list, { stage: 'review' })).rows;
    const movedIds = listed.filter(row => row.moneyMoved).map(row => row._id).sort();
    expect(movedIds).toEqual([(await s.credit(earned))._id, done._id, moved._id].sort());

    // prepicked: true matches client-side filtering and preserves partial.
    await s.t.run(ctx => ctx.db.patch((done._id), { prepicked: true }));
    const allReview = await s.admin.query(api.marketing.referralLedger.list, { stage: 'review' });
    const prepickedOnly = await s.admin.query(api.marketing.referralLedger.list, { stage: 'review', prepicked: true });
    expect(prepickedOnly).toEqual({ rows: allReview.rows.filter(row => row.prepicked), partial: allReview.partial });

    const refused = 'Money already moved on this credit: decide it on its own';
    for (const decision of ['approved', 'rejected'] as const) {
      const result = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
        items: await s.items(earned, completed, unlinked, twoFlags), group: 'referral_claimed_slug', decision, reason: 'Checked the booking',
      });
      expect(result.done).toEqual([]);
      expect(result.failed.map(item => item.message)).toEqual([refused, refused, refused, 'Only credits with the same flag can be decided together']);
      for (const id of [earned, completed, unlinked, twoFlags]) expect(await s.credit(id)).toMatchObject({ stage: 'review', state: 'pending' });
      // No reversal, no settle: only the line it already had.
      expect(await s.lines((await s.credit(earned))._id)).toEqual([['earn', 5_000, null]]);
      expect(await s.credit(completed)).toMatchObject({ completedAt: clock - 1_000, releaseAt: clock + 1_000 });
    }
    // The clean one still goes through, and its Undo writes no line either.
    const ok = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items: await s.items(clean), group: 'referral_claimed_slug', decision: 'approved', reason: 'Checked the booking',
    });
    expect(ok.failed).toEqual([]);
    expect((await s.admin.mutation(api.marketing.commands.decideCredits.undoDecisions, { items: ok.done })).failed).toEqual([]);
    expect(await s.lines((await s.credit(clean))._id)).toEqual([]);
  });

  it('refuses an Undo once a line was written for the credit since, approved or rejected, and changes nothing', async () => {
    const s = await setup();
    await s.partner('anna');
    const [approved, rejected] = [await s.book('r/anna'), await s.book('r/anna')];
    const approve = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items: await s.items(approved), group: 'referral_claimed_slug', decision: 'approved', reason: 'Checked the booking',
    });
    const reject = await s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items: await s.items(rejected), group: 'referral_claimed_slug', decision: 'rejected', reason: 'Booked on their own',
    });
    // A line lands for each before the Undo (a release that earned, a correction), with no new revision.
    await s.earn(approved, 5_000);
    await s.earn(rejected, 5_000);
    const before = [await s.credit(approved), await s.credit(rejected)];
    const undone = await s.admin.mutation(api.marketing.commands.decideCredits.undoDecisions, { items: [...approve.done, ...reject.done] });
    expect(undone.done).toEqual([]);
    expect(undone.failed.map(item => item.message)).toEqual(['Money moved on this credit since: change it on its own', 'Money moved on this credit since: change it on its own']);
    expect([await s.credit(approved), await s.credit(rejected)]).toEqual(before);
    for (const row of before) expect(await s.lines(row._id)).toEqual([['earn', 5_000, null]]);
  });

  it('refuses bad batches and roles that do not review credits', async () => {
    const s = await setup();
    await s.partner('anna');
    const id = await s.book('r/anna');
    const items = await s.items(id);
    const decide = (args: Partial<{ items: typeof items; reason: string }>) => s.admin.mutation(api.marketing.commands.decideCredits.decideCredits, {
      items, group: 'referral_claimed_slug', decision: 'approved', reason: 'Checked the booking', ...args,
    });
    await expect(decide({ items: [] })).rejects.toThrow('Choose 1–50 credits');
    await expect(decide({ items: [...items, ...items] })).rejects.toThrow('in a batch once');
    await expect(decide({ items: Array.from({ length: 51 }, () => items[0]!) })).rejects.toThrow('Choose 1–50 credits');
    await expect(decide({ reason: '  ' })).rejects.toThrow('Give a reason');

    await s.t.run(ctx => ctx.db.insert('marketingGrants', { email: 'marketer@example.com', role: 'marketer', tokenIdentifier: 'marketer', createdAt: 1, updatedAt: 1, updatedByEmail: 'admin@example.com' }));
    const marketer = s.t.withIdentity({ email: 'marketer@example.com', emailVerified: true, tokenIdentifier: 'marketer' });
    await expect(marketer.mutation(api.marketing.commands.decideCredits.decideCredits, { items, group: 'referral_claimed_slug', decision: 'approved', reason: 'x' })).rejects.toThrow();
    await expect(marketer.mutation(api.marketing.commands.decideCredits.undoDecisions, { items })).rejects.toThrow();
    // A marketer still sees the count.
    expect(await marketer.query(api.marketing.affiliateOverview.needsDecision, {})).toEqual({ count: 1, more: false });

    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', '');
    await expect(decide({})).rejects.toThrow('not switched on');
    expect(await s.credit(id)).toMatchObject({ stage: 'review', state: 'pending' });
  });
});

describe('Partners that start active', () => {
  it('opens the new partner and its link at once, and records it; existing partners keep Pause and Activate', async () => {
    const s = await setup();
    const id = await s.admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: 'Nok', slug: 'nok', campaignId: s.campaignId, active: true });
    const paused = await s.admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: 'Ploy', slug: 'ploy', campaignId: s.campaignId });
    const rows = (await s.admin.query(api.marketing.affiliates.listAffiliates, {})).rows;
    expect(rows.find(row => row._id === id)).toMatchObject({ status: 'active', linkStatus: 'active' });
    expect(rows.find(row => row._id === paused)).toMatchObject({ status: 'paused', linkStatus: 'draft' });
    const history = await s.t.run(async ctx => (await ctx.db.query('recordChanges').take(50)).filter(change => change.entityId === id));
    expect(history).toMatchObject([{ kind: 'created', after: { name: 'Nok', status: 'active' } }]);
    await expect(s.admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { id, name: 'Nok', slug: 'nok', campaignId: s.campaignId, active: false }))
      .rejects.toThrow('from its card');
  });
});
