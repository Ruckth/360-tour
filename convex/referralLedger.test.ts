// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { captureAffiliateSnapshot, creditTerms, syncAffiliateCredit } from './marketing/affiliateCredits';
import { basisAmount } from './shared/referralLedger';
import { PROGRAMME_DEFAULTS, commissionFor, type ProgrammeSettings } from './shared/referralProgram';
import { DAY_MS, resortMidnight } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const START = Date.parse('2026-11-07T10:00:00Z');
/** The stay in `book()` checks out on 12 November; the sweep sees it complete from the next resort day. */
const CHECKED_OUT = resortMidnight('2026-11-12');
const AFTER_STAY = Date.parse('2026-11-13T03:00:00Z');
const PERCENT = (bps: number) => ({ kind: 'percent' as const, bps });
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
  const property = (slug: string) => t.run(ctx => ctx.db.insert('properties', {
    slug, name: 'Villa', tagline: '', description: '', pricePerNight: 100_000, currency: 'THB', maxGuests: 4,
    bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
  }));
  const propertyId = await property('villa');
  const campaignId = await admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  /** An active partner of a programme type. */
  const partner = async (slug: string, partnerType?: string) => {
    const id = await admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: slug, slug, campaignId, contactEmail: `${slug}@example.com` });
    await admin.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId: id, status: 'active' });
    if (partnerType) await t.run(ctx => ctx.db.patch(id, { partnerType }));
    return id;
  };
  const coupon = async (affiliateId: Id<'marketingAffiliates'>, code = 'STAY100') => {
    const { couponId } = await admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code, benefit: { kind: 'fixed', amount: 10_000 }, scope: 'accommodation' });
    await admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
    await admin.mutation(api.marketing.commands.assignCoupon.assignCoupon, { affiliateId, couponId });
    return couponId;
  };
  /** A recorded click on the partner's canonical link for this visitor. */
  const clicked = async (affiliateId: Id<'marketingAffiliates'>, visitorKey: string) => {
    const row = (await admin.query(api.marketing.affiliates.listAffiliates, {})).rows.find(r => r._id === affiliateId)!;
    await t.run(ctx => ctx.db.insert('marketingSessions', { visitorKey, linkId: row.canonicalLinkId!, campaignId, landingPath: '/booking', startedAt: Date.now() - 1000 }));
  };
  let bookings = 0;
  /** A ฿2,000 two-night stay (10–12 November) in its own villa, so every test sale has free dates. */
  const book = async (options: { slug?: string; couponCode?: string; email?: string; visitorKey?: string } = {}) => {
    bookings += 1;
    await property(`villa-${bookings}`);
    return t.mutation(api.bookings.bookings.create, {
      propertySlug: `villa-${bookings}`, guestName: 'Guest', guestEmail: options.email ?? `guest${bookings}@example.com`, guestPhone: '+66811112222',
      checkIn: '2026-11-10', checkOut: '2026-11-12', guests: 2, couponCode: options.couponCode,
      ...(options.slug || options.visitorKey ? { marketing: { ...(options.slug ? { slug: options.slug } : {}), ...(options.visitorKey ? { visitorKey: options.visitorKey } : {}) } } : {}),
    });
  };
  const pay = async (bookingId: Id<'bookings'>) => {
    const booking = (await t.run(ctx => ctx.db.get(bookingId)))!;
    await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
      bookingId, expectedRevision: booking.revision ?? 0, expectedAmount: booking.total - (booking.amountPaid ?? 0), method: 'cash', idempotencyKey: `payment-${bookingId}`,
    });
  };
  /**
   * Money returned to the guest, then the same credit sync the booking money commands run. (A refund on a
   * live stay first needs a price correction at the desk; the credit only sees the money.)
   */
  const refund = (bookingId: Id<'bookings'>, amount: number) => t.run(async (ctx: MutationCtx) => {
    const booking = (await ctx.db.get(bookingId))!;
    const amountRefunded = booking.amountRefunded + amount;
    await ctx.db.patch(bookingId, { amountRefunded, ...(amountRefunded >= booking.amountPaid ? { paymentStatus: 'refunded' as const } : {}) });
    await syncAffiliateCredit(ctx, { bookingId });
  });
  /**
   * Money moved at the desk, then the credit sync the booking money commands run; `unlinked`: a paid row
   * was moved between this sale and another.
   */
  const moveMoney = (bookingId: Id<'bookings'>, fields: { amountPaid?: number; amountRefunded?: number; paymentStatus?: 'pending' | 'paid' | 'refunded' }, unlinked = false) =>
    t.run(async (ctx: MutationCtx) => {
      await ctx.db.patch(bookingId, fields);
      await syncAffiliateCredit(ctx, { bookingId }, 'system:affiliate', unlinked ? 'payment_unlinked' : undefined);
    });
  const credit = (bookingId: Id<'bookings'>) =>
    t.run(async ctx => (await ctx.db.query('affiliateCredits').withIndex('by_sourceKey', q => q.eq('sourceKey', `booking:${bookingId}`)).unique())!);
  const lines = (creditId?: Id<'affiliateCredits'>) =>
    t.run(async ctx => (await ctx.db.query('referralLedger').take(100)).filter(line => !creditId || line.creditId === creditId));
  const changes = (creditId: Id<'affiliateCredits'>) =>
    t.run(async ctx => (await ctx.db.query('affiliateCreditChanges').take(100)).filter(change => change.creditId === creditId).map(change => change.kind));
  /** The hourly job: tracked credits whose sale completed go on hold, due ones are released. */
  const sweep = async (at = clock) => {
    await t.mutation(internal.marketing.referralLedger.release, { phase: 'complete', cursor: null, sweepAt: at });
    await t.mutation(internal.marketing.referralLedger.release, { phase: 'release', cursor: null, sweepAt: at });
  };
  const settings = async () => (await admin.query(api.marketing.program.current, {}));
  const saveSettings = async (edit: (settings: ProgrammeSettings) => void) => {
    const now = await settings();
    const next = structuredClone(now.settings);
    edit(next);
    return admin.mutation(api.marketing.program.save, { expectedVersion: now.version, expectedInForce: now.inForceVersion, settings: next, reason: 'Test change' });
  };
  const review = async (bookingId: Id<'bookings'>, decision: 'approved' | 'rejected', affiliateId?: Id<'marketingAffiliates'>) => {
    const row = await credit(bookingId);
    return admin.mutation(api.marketing.commands.reviewCredit.reviewCredit, {
      creditId: row._id, expectedRevision: row.revision, decision, reason: 'Checked the referral', ...(affiliateId ? { affiliateId } : {}),
    });
  };
  /** Paid, checked out and past the 14-day hold: payable with one earn line. */
  const payable = async (bookingId: Id<'bookings'>) => {
    await pay(bookingId);
    clock = AFTER_STAY;
    await sweep();
    clock = (await credit(bookingId)).releaseAt!;
    await sweep();
  };
  return { t, admin, propertyId, partner, coupon, clicked, book, pay, refund, moveMoney, payable, credit, lines, changes, sweep, saveSettings, review };
}

/** A snapshot whose only candidate is the partner, of the type frozen when the sale was made. */
const frozenSnapshot = (affiliateId: Id<'marketingAffiliates'>, partnerType: string) => ({
  capturedAt: 1, programVersion: 0, flags: [], affiliateId,
  candidates: [{ affiliateId, name: 'Partner', slug: 'partner', origin: 'coupon' as const, eligible: true, partnerType }],
});

/** 5% (the desk type's stay rate) of the money collected less its included VAT. */
const deskStay = (collected: number) => commissionFor(PERCENT(500), basisAmount(collected, 'net'));

describe('switched off', () => {
  it('keeps today’s credits: no stage, no programme version, no ledger lines, and the sweep does nothing', async () => {
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', '');
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    const { bookingId } = await s.book({ couponCode: 'STAY100' });
    await s.pay(bookingId);
    const row = await s.credit(bookingId);
    expect(row).toMatchObject({ affiliateId: anna, state: 'pending', eligible: true, eligibleNet: 190_000, approvedNet: 0 });
    for (const field of ['stage', 'programVersion', 'payee', 'expected', 'parts', 'releaseAt', 'autoApproved'] as const) expect(row[field]).toBeUndefined();
    expect(row.snapshot.programVersion).toBeUndefined();
    expect(row.snapshot.flags).toEqual([]);

    clock = AFTER_STAY + 30 * DAY_MS;
    await s.sweep();
    expect(await s.credit(bookingId)).toEqual(row);
    expect(await s.lines()).toEqual([]);
    expect(await s.admin.query(api.marketing.referralLedger.stages, {})).toMatchObject({ enabled: false });

    // Switching on later doesn't move sales captured while it was off: review works exactly as today.
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
    await s.review(bookingId, 'approved');
    const approved = await s.credit(bookingId);
    expect(approved).toMatchObject({ state: 'approved', approvedNet: 190_000 });
    expect(approved.stage).toBeUndefined();
    await s.sweep();
    expect(await s.lines()).toEqual([]);
  });
});

describe('referral stages', () => {
  it('moves a clean sale tracked → on hold at check-out → payable after the hold, with one earn line', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    const { bookingId } = await s.book({ couponCode: 'STAY100' });
    let row = await s.credit(bookingId);
    expect(row).toMatchObject({
      stage: 'tracked', state: 'approved', autoApproved: true, programVersion: 0, expected: 0,
      payee: { kind: 'partner', affiliateId: anna }, snapshot: { programVersion: 0, flags: [] },
    });
    await s.pay(bookingId);
    const expected = deskStay(190_000);
    row = await s.credit(bookingId);
    expect(row).toMatchObject({ stage: 'tracked', expected, approvedNet: 190_000, parts: [{ category: 'stays', net: 190_000, rate: PERCENT(500), amount: expected }] });

    await s.sweep();
    expect((await s.credit(bookingId)).stage).toBe('tracked');
    clock = AFTER_STAY;
    await s.sweep();
    row = await s.credit(bookingId);
    expect(row).toMatchObject({ stage: 'on_hold', completedAt: CHECKED_OUT, releaseAt: CHECKED_OUT + 14 * DAY_MS });
    const balances = await s.admin.query(api.marketing.referralLedger.partnerBalances, {});
    expect(balances.rows.find(r => r.affiliateId === anna)).toMatchObject({ onHold: expected, payable: 0 });

    await s.sweep(row.releaseAt! - 1);
    expect((await s.credit(bookingId)).stage).toBe('on_hold');
    await s.sweep(row.releaseAt!);
    expect(await s.credit(bookingId)).toMatchObject({ stage: 'payable', expected });
    expect(await s.lines()).toMatchObject([{ creditId: row._id, kind: 'earn', amount: expected, payeeKind: 'partner', affiliateId: anna, programVersion: 0 }]);
    await s.sweep(row.releaseAt! + DAY_MS);
    expect(await s.lines()).toHaveLength(1);

    expect((await s.admin.query(api.marketing.referralLedger.partnerBalances, {})).rows.find(r => r.affiliateId === anna))
      .toMatchObject({ onHold: 0, payable: expected });
    const stages = (await s.admin.query(api.marketing.referralLedger.stages, {})).stages;
    expect(stages.find(r => r.stage === 'payable')).toEqual({ stage: 'payable', count: 1, expected });
    expect((await s.admin.query(api.marketing.referralLedger.list, { stage: 'payable' })).rows).toMatchObject([{ _id: row._id, stage: 'payable', payeeKind: 'partner', expected }]);
    expect(await s.changes(row._id)).toEqual(['created', 'auto_approved', 'amount_changed', 'stage_changed', 'stage_changed']);
  });

  it('sends flagged and over-limit sales to review, and keeps sales without terms tracked only', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const bob = await s.partner('bob');
    await s.coupon(bob, 'BOB100');

    // A link claimed by slug only is a review flag.
    const flagged = (await s.book({ slug: 'r/anna' })).bookingId;
    expect(await s.credit(flagged)).toMatchObject({ stage: 'review', state: 'pending', snapshot: { flags: ['referral_claimed_slug'] } });
    await s.pay(flagged);
    await s.review(flagged, 'approved', anna);
    expect(await s.credit(flagged)).toMatchObject({ stage: 'tracked', state: 'approved', expected: deskStay(200_000) });

    // A partner without a commission on the sale: tracked only, nothing to pay or review.
    const noTerms = (await s.book({ couponCode: 'BOB100' })).bookingId;
    await s.pay(noTerms);
    expect(await s.credit(noTerms)).toMatchObject({ stage: 'tracked_only', expected: 0, payee: { kind: 'partner', affiliateId: bob } });
    clock = AFTER_STAY;
    await s.sweep(AFTER_STAY + 60 * DAY_MS);
    expect((await s.credit(noTerms)).stage).toBe('tracked_only');

    // Commission above the approval limit is reviewed once the booking is paid.
    clock = START;
    await s.saveSettings(x => {
      x.attribution.approveAbove = 50_000;
      x.partners.overrides = [{ affiliateId: anna, category: 'stays', rate: { kind: 'fixed', amount: 60_000 } }];
    });
    await s.coupon(anna, 'ANNA100');
    const big = (await s.book({ couponCode: 'ANNA100' })).bookingId;
    expect(await s.credit(big)).toMatchObject({ stage: 'tracked', autoApproved: true });
    await s.pay(big);
    const row = await s.credit(big);
    expect(row).toMatchObject({ stage: 'review', state: 'pending', autoApproved: false, programVersion: 1 });
    expect((await s.changes(row._id)).slice(-1)).toEqual(['review_required']);
    // Rejected: void, nothing owed.
    await s.review(big, 'rejected');
    expect(await s.credit(big)).toMatchObject({ stage: 'void', state: 'rejected', expected: 0 });
  });

  it('voids a sale refunded before it is payable and appends a reversal line after', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    const early = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.pay(early);
    await s.refund(early, 190_000);
    expect(await s.credit(early)).toMatchObject({ stage: 'void', state: 'reversed', expected: 0, approvedNet: 0 });

    const late = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.pay(late);
    clock = AFTER_STAY;
    await s.sweep();
    const row = await s.credit(late);
    clock = row.releaseAt!;
    await s.sweep();
    const earned = deskStay(190_000);
    expect(await s.credit(late)).toMatchObject({ stage: 'payable', expected: earned });

    // A partial refund lowers what is owed with one negative line; a full refund takes the rest.
    await s.refund(late, 90_000);
    const lower = deskStay(100_000);
    expect(await s.credit(late)).toMatchObject({ stage: 'payable', expected: lower });
    await s.refund(late, 100_000);
    expect(await s.credit(late)).toMatchObject({ stage: 'payable', expected: 0, state: 'reversed' });
    const ledger = await s.lines(row._id);
    expect(ledger.map(line => [line.kind, line.amount, line.note])).toEqual([
      ['earn', earned, undefined],
      ['reversal', lower - earned, 'money_dropped'],
      ['reversal', -lower, 'sale_closed'],
    ]);
    expect(ledger.reduce((total, line) => total + line.amount, 0)).toBe(0);
    expect(await s.lines((await s.credit(early))._id)).toEqual([]);
  });
});

describe('credits sent back to review', () => {
  const notes = async (s: Awaited<ReturnType<typeof setup>>, creditId: Id<'affiliateCredits'>) =>
    (await s.lines(creditId)).map(line => [line.kind, line.amount, line.note]);

  it('reopens a payable credit when money moves, and approving again earns only the difference', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    const { bookingId } = await s.book({ couponCode: 'STAY100' });
    await s.payable(bookingId);
    const full = deskStay(190_000);
    const part = deskStay(100_000);
    // ฿900 of the payment is moved to another sale: back to review, and what was earned drops to the money left.
    await s.moveMoney(bookingId, { amountPaid: 100_000, paymentStatus: 'pending' }, true);
    const row = await s.credit(bookingId);
    expect(row).toMatchObject({ stage: 'review', state: 'pending', expected: part });
    // The payment comes back: nothing is earned again until the credit is approved.
    await s.moveMoney(bookingId, { amountPaid: 190_000, paymentStatus: 'paid' });
    expect(await s.credit(bookingId)).toMatchObject({ stage: 'review', state: 'pending', expected: full });
    expect(await notes(s, row._id)).toEqual([['earn', full, undefined], ['reversal', part - full, 'money_dropped']]);
    // Approved after the stay: on hold, then released with a fresh earn line for the difference.
    await s.review(bookingId, 'approved', anna);
    expect(await s.credit(bookingId)).toMatchObject({ stage: 'on_hold', state: 'approved', releaseAt: CHECKED_OUT + 14 * DAY_MS });
    await s.sweep();
    expect(await s.credit(bookingId)).toMatchObject({ stage: 'payable', expected: full });
    expect(await notes(s, row._id)).toEqual([['earn', full, undefined], ['reversal', part - full, 'money_dropped'], ['earn', full - part, undefined]]);
  });

  it('voids a reopened credit on rejection and reverses everything it earned', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    const { bookingId } = await s.book({ couponCode: 'STAY100' });
    await s.payable(bookingId);
    await s.moveMoney(bookingId, { amountPaid: 100_000, paymentStatus: 'pending' }, true);
    await s.review(bookingId, 'rejected');
    const row = await s.credit(bookingId);
    expect(row).toMatchObject({ stage: 'void', state: 'rejected', expected: 0 });
    const full = deskStay(190_000);
    const part = deskStay(100_000);
    expect(await notes(s, row._id)).toEqual([['earn', full, undefined], ['reversal', part - full, 'money_dropped'], ['reversal', -part, 'rejected']]);
    // Nothing more is released.
    await s.sweep(row.updatedAt + 30 * DAY_MS);
    expect(await s.lines(row._id)).toHaveLength(3);
  });

  it('reinstates a voided or refunded credit through review, and the release earns it again', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    const full = deskStay(190_000);
    // Refunded before it was payable: void, nothing earned.
    const early = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.pay(early);
    await s.refund(early, 190_000);
    expect(await s.credit(early)).toMatchObject({ stage: 'void', state: 'reversed' });
    // Refunded after it was payable: the earn line is reversed.
    const late = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.payable(late);
    await s.refund(late, 190_000);
    expect(await s.credit(late)).toMatchObject({ stage: 'payable', state: 'reversed', expected: 0 });

    // Both refunds were recorded on the wrong sale and moved off: review again, then approve.
    for (const id of [early, late]) {
      await s.moveMoney(id, { amountRefunded: 0, paymentStatus: 'paid' }, true);
      expect(await s.credit(id)).toMatchObject({ stage: 'review', state: 'pending', expected: full });
      await s.review(id, 'approved', anna);
      expect(await s.credit(id)).toMatchObject({ stage: 'on_hold', state: 'approved' });
    }
    await s.sweep();
    for (const id of [early, late]) expect(await s.credit(id)).toMatchObject({ stage: 'payable', expected: full });
    expect(await notes(s, (await s.credit(early))._id)).toEqual([['earn', full, undefined]]);
    expect(await notes(s, (await s.credit(late))._id)).toEqual([['earn', full, undefined], ['reversal', -full, 'sale_closed'], ['earn', full, undefined]]);
  });
});

describe('Undo for Nobody and No credit', () => {
  const visitor = (n: number) => `mv_${String(n).repeat(32)}`;

  it('sends a decided-against credit back to Review with its frozen pick, and refuses a paid or changed one', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const bob = await s.partner('bob', 'creator');
    await s.coupon(bob, 'BOB100');
    // Pre-picked by the claim order (Bob's code), then moved to nobody in Review.
    await s.clicked(anna, visitor(1));
    const picked = (await s.book({ visitorKey: visitor(1), couponCode: 'BOB100' })).bookingId;
    // A conflict sent to Review, decided as Nobody.
    await s.saveSettings(x => { x.attribution.conflicts = 'review'; });
    await s.clicked(anna, visitor(2));
    const conflict = (await s.book({ visitorKey: visitor(2), couponCode: 'BOB100' })).bookingId;
    for (const id of [picked, conflict]) await s.pay(id);
    const bobEarns = commissionFor(PERCENT(800), basisAmount(190_000, 'net'));
    const reopen = (row: { _id: Id<'affiliateCredits'>; revision: number }, revision = row.revision) =>
      s.admin.mutation(api.marketing.commands.reopenCredit.reopenCredit, { creditId: row._id, expectedRevision: revision, reason: 'Undo' });

    let row = await s.credit(conflict);
    expect(row).toMatchObject({ stage: 'review', payee: { kind: 'partner', affiliateId: bob } });
    await expect(reopen(row)).rejects.toThrow('Only a credit decided as Nobody or No credit');
    await s.admin.mutation(api.marketing.commands.reviewCredit.reviewCredit, {
      creditId: row._id, expectedRevision: row.revision, decision: 'rejected', reason: 'Nobody gets this sale',
    });
    row = await s.credit(conflict);
    expect(row).toMatchObject({ stage: 'void', state: 'rejected', expected: 0 });
    await expect(reopen(row, row.revision - 1)).rejects.toThrow('refresh');
    await reopen(row);
    row = await s.credit(conflict);
    expect(row).toMatchObject({ stage: 'review', state: 'pending', payee: { kind: 'partner', affiliateId: bob }, affiliateId: bob, expected: bobEarns, approvedNet: 0, prepicked: false });
    expect(row.reason).toBeUndefined();
    const history = await s.t.run(async ctx => (await ctx.db.query('affiliateCreditChanges').take(100)).filter(change => change.creditId === row._id).pop());
    expect(history).toMatchObject({ kind: 'reopened', reason: 'Undo', state: 'pending', revision: row.revision });
    // Decided again from scratch: Anna this time.
    await s.review(conflict, 'approved', anna);
    expect(await s.credit(conflict)).toMatchObject({ stage: 'tracked', state: 'approved', payee: { kind: 'partner', affiliateId: anna } });

    // Moved to nobody from the pre-picked list: the payee comes back from the frozen pick.
    row = await s.credit(picked);
    await s.admin.mutation(api.marketing.commands.changeCreditPick.changeCreditPick, { creditId: row._id, expectedRevision: row.revision, pick: { kind: 'nobody' }, reason: 'Booked on their own' });
    row = await s.credit(picked);
    expect(row).toMatchObject({ stage: 'void', state: 'rejected' });
    expect(row.payee).toBeUndefined();
    await reopen(row);
    expect(await s.credit(picked)).toMatchObject({ stage: 'review', state: 'pending', payee: { kind: 'partner', affiliateId: bob }, expected: bobEarns });
    expect(await s.lines()).toEqual([]);

    // Paid: never back to Review this way.
    await s.t.run(ctx => ctx.db.patch(row._id, { stage: 'paid', state: 'approved' }));
    await expect(reopen(await s.credit(picked))).rejects.toThrow('not paid');
  });
});

describe('who gets the sale', () => {
  const visitor = (n: number) => `mv_${String(n).repeat(32)}`;

  it('pre-picks by the claim order (code beats link by default), or sends conflicts to review', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const bob = await s.partner('bob', 'creator');
    await s.coupon(bob, 'BOB100');

    await s.clicked(anna, visitor(1));
    const first = (await s.book({ visitorKey: visitor(1), couponCode: 'BOB100' })).bookingId;
    expect(await s.credit(first)).toMatchObject({
      stage: 'tracked', prepicked: true, affiliateId: bob, payee: { kind: 'partner', affiliateId: bob }, snapshot: { flags: ['affiliate_conflict'] },
    });

    await s.saveSettings(x => { x.attribution.order = ['partner', 'code', 'invite']; });
    await s.clicked(anna, visitor(2));
    const second = (await s.book({ visitorKey: visitor(2), couponCode: 'BOB100' })).bookingId;
    expect(await s.credit(second)).toMatchObject({ stage: 'tracked', prepicked: true, payee: { kind: 'partner', affiliateId: anna } });

    await s.saveSettings(x => { x.attribution.conflicts = 'review'; });
    await s.clicked(anna, visitor(3));
    const third = (await s.book({ visitorKey: visitor(3), couponCode: 'BOB100' })).bookingId;
    expect(await s.credit(third)).toMatchObject({ stage: 'review', state: 'pending', programVersion: 2 });
    // The first sale keeps the version it froze.
    expect((await s.credit(first)).programVersion).toBe(0);
  });

  it('flags self-referral by email and phone, and a busy device', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    await s.t.run(ctx => ctx.db.patch(anna, { contactPhone: '081 111 2222' }));
    const byEmail = (await s.book({ couponCode: 'STAY100', email: 'anna@example.com' })).bookingId;
    expect((await s.credit(byEmail)).snapshot.flags).toEqual(['self_referral']);
    // The public booking form doesn't pass the phone yet (PR8 does); the capture checks it when given.
    const flags = await s.t.run(async ctx => (await captureAffiliateSnapshot(ctx, {
      couponId: (await ctx.db.query('coupons').first())!._id, guestEmail: 'someone@example.com', guestPhone: '+66811112222', staff: false,
    })).flags);
    expect(flags).toEqual(['self_referral']);

    await s.saveSettings(x => { x.attribution.deviceLimit = 2; });
    for (let n = 0; n < 2; n++) {
      const id = (await s.book({ couponCode: 'STAY100', visitorKey: visitor(9) })).bookingId;
      expect((await s.credit(id)).snapshot.flags).toEqual([]);
    }
    const busy = (await s.book({ couponCode: 'STAY100', visitorKey: visitor(9) })).bookingId;
    expect(await s.credit(busy)).toMatchObject({ stage: 'review', snapshot: { flags: ['device_limit'] } });
  });

  it('lets staff change the pick until paid, moving payable money with ledger lines', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const bob = await s.partner('bob', 'creator');
    await s.coupon(bob, 'BOB100');
    await s.clicked(anna, visitor(4));
    const bookingId = (await s.book({ visitorKey: visitor(4), couponCode: 'BOB100' })).bookingId;
    await s.pay(bookingId);
    clock = AFTER_STAY;
    await s.sweep();
    clock = (await s.credit(bookingId)).releaseAt!;
    await s.sweep();
    let row = await s.credit(bookingId);
    const bobEarned = commissionFor(PERCENT(800), basisAmount(190_000, 'net'));
    expect(row).toMatchObject({ stage: 'payable', expected: bobEarned, payee: { kind: 'partner', affiliateId: bob } });

    const change = (pick: { kind: 'partner'; affiliateId: Id<'marketingAffiliates'> } | { kind: 'nobody' }) =>
      s.admin.mutation(api.marketing.commands.changeCreditPick.changeCreditPick, { creditId: row._id, expectedRevision: row.revision, pick, reason: 'Anna sent the guest' });
    await expect(s.admin.mutation(api.marketing.commands.changeCreditPick.changeCreditPick, {
      creditId: row._id, expectedRevision: row.revision - 1, pick: { kind: 'partner', affiliateId: anna }, reason: 'Stale',
    })).rejects.toThrow('refresh');
    await change({ kind: 'partner', affiliateId: anna });
    row = await s.credit(bookingId);
    const annaEarned = deskStay(190_000);
    expect(row).toMatchObject({ stage: 'payable', prepicked: false, affiliateId: anna, payee: { kind: 'partner', affiliateId: anna }, expected: annaEarned });
    expect((await s.lines(row._id)).map(line => [line.kind, line.affiliateId, line.amount])).toEqual([
      ['earn', bob, bobEarned], ['reversal', bob, -bobEarned], ['earn', anna, annaEarned],
    ]);
    await change({ kind: 'nobody' });
    row = await s.credit(bookingId);
    expect(row).toMatchObject({ stage: 'void', state: 'rejected', expected: 0 });
    expect((await s.lines(row._id)).reduce((total, line) => total + line.amount, 0)).toBe(0);
    expect((await s.changes(row._id)).filter(kind => kind === 'pick_changed')).toHaveLength(2);
  });
});

describe('guest invites', () => {
  async function guestSetup() {
    const s = await setup();
    const inviter = await s.t.run(ctx => ctx.db.insert('customers', {
      name: 'Nicha', email: 'nicha@example.com', emailNormalized: 'nicha@example.com', phone: '+66899999999', revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1,
    }));
    let n = 0;
    /** A paid stay referred by the inviter (calls capture directly). */
    const referred = (options: { email?: string; total?: number; couponId?: Id<'coupons'> } = {}) => s.t.run(async (ctx: MutationCtx) => {
      n += 1;
      const snapshot = await captureAffiliateSnapshot(ctx, {
        guestEmail: options.email ?? `friend${n}@example.com`, staff: false, ...(options.couponId ? { couponId: options.couponId } : {}),
        invite: { customerId: inviter, code: 'NICHA', firstName: 'Nicha', via: 'link', eligible: true },
      });
      const total = options.total ?? 200_000;
      const bookingId = await insertFixture(ctx, 'bookings', {
        propertyId: s.propertyId, guestName: 'Friend', guestEmail: options.email ?? `friend${n}@example.com`, guestPhone: '0812345678', guests: 2, nights: 2,
        subtotal: total, discountAmount: 0, total, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now(),
        checkIn: '2026-11-10', checkOut: '2026-11-12', affiliateSnapshot: snapshot,
      });
      await syncAffiliateCredit(ctx, { bookingId });
      return bookingId;
    });
    return { ...s, inviter, referred };
  }

  it('pays the inviting guest after the release days, with a milestone bonus on the third friend', async () => {
    const s = await guestSetup();
    const ids = [await s.referred(), await s.referred(), await s.referred()];
    const first = await s.credit(ids[0]!);
    expect(first).toMatchObject({
      stage: 'tracked', payee: { kind: 'guest', customerId: s.inviter }, inviterCustomerId: s.inviter,
      expected: 50_000, parts: [],
    });
    clock = AFTER_STAY;
    await s.sweep();
    expect(await s.credit(ids[0]!)).toMatchObject({ stage: 'on_hold', releaseAt: CHECKED_OUT + 7 * DAY_MS });
    await s.sweep(CHECKED_OUT + 7 * DAY_MS);
    const lines = await s.lines();
    expect(lines.map(line => [line.kind, line.amount, line.payeeKind, line.customerId, line.note])).toEqual([
      ['earn', 50_000, 'guest', s.inviter, undefined],
      ['earn', 50_000, 'guest', s.inviter, undefined],
      ['earn', 50_000, 'guest', s.inviter, undefined],
      ['milestone', 100_000, 'guest', s.inviter, 'milestone_3'],
    ]);
  });

  it('stops rewards at the yearly cap (the 11th by default) and voids the capped credit', async () => {
    const s = await guestSetup();
    const ids: Id<'bookings'>[] = [];
    for (let n = 0; n < 11; n++) ids.push(await s.referred());
    clock = AFTER_STAY;
    await s.sweep();
    await s.sweep(CHECKED_OUT + 7 * DAY_MS);
    const lines = (await s.lines()).map(line => [line.kind, line.amount, line.note]);
    expect(lines.filter(line => line[0] === 'earn' && line[1] === 50_000)).toHaveLength(10);
    expect(lines.filter(line => line[0] === 'milestone')).toEqual([['milestone', 100_000, 'milestone_3']]);
    expect(lines[lines.length - 1]).toEqual(['earn', 0, 'cap_reached']);
    const stages = (await Promise.all(ids.map(id => s.credit(id)))).map(row => row.stage);
    expect(stages).toEqual([...Array<string>(10).fill('payable'), 'void']);
  });

  it('flags a friend using the inviter’s own email, and staff can approve it for the inviting guest', async () => {
    const s = await guestSetup();
    const id = await s.referred({ email: 'nicha@example.com' });
    const row = await s.credit(id);
    expect(row).toMatchObject({ stage: 'review', state: 'pending', payee: { kind: 'guest', customerId: s.inviter }, snapshot: { flags: ['self_referral'] } });
    // No partner is chosen: the approval is for the guest who invited.
    await s.admin.mutation(api.marketing.commands.reviewCredit.reviewCredit, {
      creditId: row._id, expectedRevision: row.revision, decision: 'approved', reason: 'Her sister booked with her email',
    });
    expect(await s.credit(id)).toMatchObject({ stage: 'tracked', state: 'approved', payee: { kind: 'guest', customerId: s.inviter }, expected: 50_000 });
    clock = AFTER_STAY;
    await s.sweep();
    await s.sweep(CHECKED_OUT + 7 * DAY_MS);
    expect(await s.credit(id)).toMatchObject({ stage: 'payable', expected: 50_000 });
    expect((await s.lines(row._id)).map(line => [line.kind, line.amount, line.payeeKind, line.customerId])).toEqual([['earn', 50_000, 'guest', s.inviter]]);
  });

  it('approves the inviting guest over the frozen partner in one call, even once that partner is archived', async () => {
    const s = await guestSetup();
    await s.saveSettings(x => { x.attribution.conflicts = 'review'; });
    const anna = await s.partner('anna', 'desk');
    const couponId = await s.coupon(anna);
    const first = await s.referred({ couponId });
    const second = await s.referred({ couponId });
    let row = await s.credit(first);
    // The partner's code comes first in the claim order, so the frozen pick is Anna.
    expect(row).toMatchObject({ stage: 'review', state: 'pending', payee: { kind: 'partner', affiliateId: anna }, affiliateId: anna, snapshot: { flags: ['affiliate_conflict'] } });
    // Money Anna already held on it (earned before it went back to Review) goes back in the same write.
    await s.t.run(ctx => ctx.db.insert('referralLedger', {
      creditId: row._id, payeeKind: 'partner', affiliateId: anna, kind: 'earn', amount: 10_000, programVersion: row.programVersion ?? 0, createdAt: Date.now(), actor: 'test',
    }));
    const decide = (id: Id<'affiliateCredits'>, revision: number, extra: { pick?: 'guest'; affiliateId?: Id<'marketingAffiliates'>; decision?: 'approved' | 'rejected' }) =>
      s.admin.mutation(api.marketing.commands.reviewCredit.reviewCredit, {
        creditId: id, expectedRevision: revision, decision: extra.decision ?? 'approved', reason: 'The friend came through Nicha', ...extra,
      });
    await expect(decide(row._id, row.revision, { pick: 'guest', affiliateId: anna })).rejects.toThrow('without a partner');
    await expect(decide(row._id, row.revision, { pick: 'guest', decision: 'rejected' })).rejects.toThrow('only to approve');
    await decide(row._id, row.revision, { pick: 'guest' });
    const revision = row.revision + 1;
    row = await s.credit(first);
    expect(row).toMatchObject({ stage: 'tracked', state: 'approved', payee: { kind: 'guest', customerId: s.inviter }, expected: 50_000, prepicked: false, revision });
    expect(row.affiliateId).toBeUndefined();
    expect((await s.lines(row._id)).map(line => [line.kind, line.payeeKind, line.amount, line.note ?? null])).toEqual([
      ['earn', 'partner', 10_000, null], ['reversal', 'partner', -10_000, 'pick_changed'],
    ]);
    expect((await s.changes(row._id)).filter(kind => kind === 'reviewed')).toHaveLength(1);

    // Anna is archived before the second sale is decided: she can't be credited, the inviting guest still can.
    await s.t.run(ctx => ctx.db.patch(anna, { status: 'archived' }));
    const other = await s.credit(second);
    await expect(decide(other._id, other.revision, { affiliateId: anna })).rejects.toThrow('Archived partner cannot receive credit');
    await decide(other._id, other.revision, { pick: 'guest' });
    expect(await s.credit(second)).toMatchObject({ stage: 'tracked', state: 'approved', payee: { kind: 'guest', customerId: s.inviter } });
  });

  it('counts only rewards that still stand: a pick change or refund takes back the milestone, and the next friend earns it again', async () => {
    const s = await guestSetup();
    await s.saveSettings(x => { x.invites.capPerYear = 3; });
    const release = async () => {
      clock = AFTER_STAY;
      await s.sweep();
      await s.sweep(CHECKED_OUT + 7 * DAY_MS);
    };
    const ids = [await s.referred(), await s.referred(), await s.referred()];
    await release();
    // Friend 3 booked on their own: their reward and the third-friend milestone go back.
    const third = await s.credit(ids[2]!);
    await s.admin.mutation(api.marketing.commands.changeCreditPick.changeCreditPick, {
      creditId: third._id, expectedRevision: third.revision, pick: { kind: 'nobody' }, reason: 'Booked on their own',
    });
    expect(await s.credit(ids[2]!)).toMatchObject({ stage: 'void', expected: 0 });
    // Friend 4 is the third standing reward: under the yearly cap of 3, and it earns the milestone again.
    ids.push(await s.referred());
    await release();
    // Friend 5 would be the fourth this year: capped.
    ids.push(await s.referred());
    await release();
    const byFriend = async () => {
      const credits = await Promise.all(ids.map(id => s.credit(id)));
      return (await s.lines()).map(line => [credits.findIndex(c => c._id === line.creditId) + 1, line.kind, line.amount, line.note ?? null]);
    };
    expect(await byFriend()).toEqual([
      [1, 'earn', 50_000, null], [2, 'earn', 50_000, null], [3, 'earn', 50_000, null], [3, 'milestone', 100_000, 'milestone_3'],
      [3, 'reversal', -50_000, 'pick_changed'], [3, 'milestone', -100_000, 'milestone_3'],
      [4, 'earn', 50_000, null], [4, 'milestone', 100_000, 'milestone_3'],
      [5, 'earn', 0, 'cap_reached'],
    ]);
    expect((await s.credit(ids[4]!)).stage).toBe('void');

    // Friend 1's stay is refunded in full: two rewards stand again, so the milestone goes back once more.
    await s.refund(ids[0]!, 200_000);
    expect((await byFriend()).slice(9)).toEqual([[1, 'reversal', -50_000, 'sale_closed'], [4, 'milestone', -100_000, 'milestone_3']]);
    expect((await s.lines()).reduce((total, line) => total + line.amount, 0)).toBe(100_000);
  });
});

describe('release job', () => {
  it('releases more than a page of credits due at once by scheduling the rest', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const count = 101;
    await s.t.run(async (ctx: MutationCtx) => {
      for (let n = 0; n < count; n++) {
        const bookingId = await insertFixture(ctx, 'bookings', {
          propertyId: s.propertyId, guestName: 'Guest', guestEmail: `guest${n}@example.com`, guestPhone: '0812345678', guests: 2, nights: 2,
          subtotal: 200_000, discountAmount: 0, total: 200_000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now(),
          checkIn: '2026-11-10', checkOut: '2026-11-12', affiliateSnapshot: frozenSnapshot(anna, 'desk'),
        });
        await syncAffiliateCredit(ctx, { bookingId });
      }
    });
    const stageCount = async (stage: 'tracked' | 'on_hold' | 'payable') =>
      (await s.admin.query(api.marketing.referralLedger.stages, {})).stages.find(row => row.stage === stage)!.count;
    expect(await stageCount('tracked')).toBe(count);
    clock = AFTER_STAY;
    await s.t.mutation(internal.marketing.referralLedger.release, { phase: 'complete', cursor: null, sweepAt: clock });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await stageCount('on_hold')).toBe(count);

    // All of them fall due at once: one run releases a page and schedules the rest.
    const due = CHECKED_OUT + 14 * DAY_MS;
    await s.t.mutation(internal.marketing.referralLedger.release, { phase: 'release', cursor: null, sweepAt: due });
    expect(await stageCount('payable')).toBe(100);
    expect(await stageCount('on_hold')).toBe(1);
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await stageCount('payable')).toBe(count);
    const lines = await s.t.run(ctx => ctx.db.query('referralLedger').take(count + 1));
    expect(lines).toHaveLength(count);
    expect(lines.every(line => line.kind === 'earn' && line.amount === deskStay(200_000))).toBe(true);
  });
});

describe('till orders', () => {
  /** Two booked ฿1,000 massages paid together at the till with the partner's ฿100 spa code. */
  async function tillSetup() {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const { couponId } = await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'SPA100', benefit: { kind: 'fixed', amount: 10_000 }, scope: 'services' });
    await s.admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
    await s.admin.mutation(api.marketing.commands.assignCoupon.assignCoupon, { affiliateId: anna, couponId });
    const visits = await s.t.run(async (ctx: MutationCtx) => {
      const serviceId = await ctx.db.insert('services', {
        slug: 'massage', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0, price: 100_000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1,
      });
      const staffId = await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
      const visit = (n: number) => insertFixture(ctx, 'appointments', {
        serviceId, staffId, start: START + n * 3_600_000, end: START + (n + 1) * 3_600_000, blockedUntil: START + (n + 1) * 3_600_000,
        guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'booked', paymentStatus: 'unpaid',
        price: 100_000, currency: 'THB', confirmationCode: `SVC-${n}`, accessToken: 'test-only', createdAt: 1,
      });
      return [await visit(1), await visit(2)] as const;
    });
    const { orderId } = await s.admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId: visits[0] });
    await s.admin.mutation(api.pos.commands.attach.attach, { orderId, appointmentId: visits[1] });
    await s.admin.mutation(api.pos.commands.applyOrderCoupon.applyOrderCoupon, { orderId, code: 'SPA100' });
    const view = (await s.admin.query(api.pos.orders.getOrder, { orderId }))!;
    await s.admin.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId, idempotencyKey: `pay:${orderId}`, expectedDue: view.totals.due, expectedRevision: view.order.revision, tenders: [{ method: 'cash', amount: view.totals.due }],
    });
    const credit = () => s.t.run(async ctx => (await ctx.db.query('affiliateCredits').withIndex('by_sourceKey', q => q.eq('sourceKey', `order:${orderId}`)).unique())!);
    const visit = (id: Id<'appointments'>) => s.t.run(async ctx => (await ctx.db.get(id))!);
    return { ...s, anna, orderId, visits, credit, visit };
  }
  /** Desk partners earn 10% on spa, on the money less its included VAT. */
  const deskSpa = (collected: number) => commissionFor(PERCENT(1000), basisAmount(collected, 'net'));

  it('captures at the till, follows a refund, completes when the other visit is cancelled, and releases', async () => {
    const s = await tillSetup();
    let row = await s.credit();
    // A sale entered by staff is reviewed before it can earn.
    expect(row).toMatchObject({
      stage: 'review', payee: { kind: 'partner', affiliateId: s.anna }, eligibleNet: 190_000, expected: deskSpa(190_000),
      snapshot: { programVersion: 0, flags: ['staff_order'], candidates: [{ affiliateId: s.anna, partnerType: 'desk', origin: 'coupon' }] },
    });
    await s.admin.mutation(api.marketing.commands.reviewCredit.reviewCredit, {
      creditId: row._id, expectedRevision: row.revision, decision: 'approved', affiliateId: s.anna, reason: 'Anna’s guest at the spa',
    });
    expect((await s.credit()).stage).toBe('tracked');

    // The second massage is refunded in full and cancelled: its money leaves the credit.
    const second = await s.visit(s.visits[1]);
    await s.admin.mutation(api.services.commands.refundAppointment.refundAppointment, {
      appointmentId: second._id, orderId: s.orderId, expectedRevision: second.revision ?? 0, amount: second.amountPaid, currency: 'THB', method: 'cash', reason: 'Guest left', idempotencyKey: `refund:${second._id}`,
    });
    await s.admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: second._id, expectedRevision: (await s.visit(second._id)).revision ?? 0 });
    expect(await s.visit(second._id)).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' });
    const kept = 190_000 - second.amountPaid;
    row = await s.credit();
    expect(row).toMatchObject({ stage: 'tracked', eligibleNet: kept, expected: deskSpa(kept), parts: [{ category: 'spa', net: kept, amount: deskSpa(kept) }] });

    // The first massage is still to come: the sale isn't complete.
    const first = await s.visit(s.visits[0]);
    clock = first.end + 1;
    await s.sweep();
    expect((await s.credit()).stage).toBe('tracked');
    // Once it is done and over, the cancelled visit doesn't hold the sale open.
    await s.t.run(ctx => ctx.db.patch(first._id, { status: 'completed' }));
    await s.sweep();
    row = await s.credit();
    expect(row).toMatchObject({ stage: 'on_hold', completedAt: first.end, releaseAt: first.end + 14 * DAY_MS });
    await s.sweep(row.releaseAt!);
    expect(await s.credit()).toMatchObject({ stage: 'payable', expected: deskSpa(kept) });
    expect((await s.lines(row._id)).map(line => [line.kind, line.amount, line.affiliateId])).toEqual([['earn', deskSpa(kept), s.anna]]);
  });
});

describe('commission terms', () => {
  it('uses own rates, fixed amounts, the gross basis and the minimum booking from the version the sale froze', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    await s.saveSettings(x => { x.partners.overrides = [{ affiliateId: anna, category: 'stays', rate: { kind: 'fixed', amount: 30_000 } }]; });
    const fixed = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.pay(fixed);
    expect(await s.credit(fixed)).toMatchObject({ programVersion: 1, expected: 30_000, parts: [{ category: 'stays', rate: { kind: 'fixed', amount: 30_000 }, amount: 30_000 }] });

    await s.saveSettings(x => { x.partners.overrides = []; x.partners.basis = 'gross'; });
    const gross = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.pay(gross);
    expect(await s.credit(gross)).toMatchObject({ programVersion: 2, expected: commissionFor(PERCENT(500), 190_000) });
    // The earlier sale keeps its frozen fixed rate when its money changes.
    await s.refund(fixed, 10_000);
    expect(await s.credit(fixed)).toMatchObject({ expected: 30_000, eligibleNet: 180_000 });

    await s.saveSettings(x => { x.partners.minBooking = 500_000; });
    const small = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.pay(small);
    expect(await s.credit(small)).toMatchObject({ stage: 'tracked', expected: 0, parts: [{ category: 'stays', amount: 0 }] });
    clock = AFTER_STAY;
    await s.sweep();
    await s.sweep(CHECKED_OUT + 14 * DAY_MS);
    expect(await s.credit(small)).toMatchObject({ stage: 'void', expected: 0 });
    expect(await s.lines((await s.credit(small))._id)).toEqual([]);
  });

  it('keeps the partner type frozen on the sale when the partner changes type later', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    await s.coupon(anna);
    const { bookingId } = await s.book({ couponCode: 'STAY100' });
    await s.pay(bookingId);
    expect((await s.credit(bookingId)).snapshot.candidates).toMatchObject([{ affiliateId: anna, partnerType: 'desk' }]);
    // Drivers earn nothing on stays; the sale keeps the desk rate it was made with through sync and release.
    await s.t.run(ctx => ctx.db.patch(anna, { partnerType: 'driver' }));
    await s.refund(bookingId, 10_000);
    expect(await s.credit(bookingId)).toMatchObject({ stage: 'tracked', expected: deskStay(180_000) });
    const later = (await s.book({ couponCode: 'STAY100' })).bookingId;
    await s.pay(later);
    expect(await s.credit(later)).toMatchObject({ stage: 'tracked_only', expected: 0 });
    clock = AFTER_STAY;
    await s.sweep();
    await s.sweep((await s.credit(bookingId)).releaseAt!);
    expect(await s.lines((await s.credit(bookingId))._id)).toMatchObject([{ kind: 'earn', amount: deskStay(180_000) }]);
  });

  it('splits an order by what each line still holds after its own refunds', async () => {
    const s = await setup();
    const driver = await s.partner('drv', 'driver');
    /** A ฿2,000 massage and ฿2,000 of extras; one kind of line is refunded in full. Drivers: spa 10%, dining off. */
    const terms = (refunded: 'service' | 'extra') => s.t.run(async (ctx: MutationCtx) => {
      const orderId = await insertFixture(ctx, 'orders', {
        status: 'paid', hasItems: true, itemCount: 3, total: 400_000, currency: 'THB', revision: 1, createdBy: 'admin@example.com', createdAt: 1, updatedAt: 1, paidAt: 1,
        affiliateSnapshot: frozenSnapshot(driver, 'driver'),
      });
      for (const [kind, name, unitPrice] of [['service', 'Massage', 200_000], ['extra', 'Lunch', 120_000], ['extra', 'Drinks', 80_000]] as const) {
        const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind, name, unitPrice, currency: 'THB', qty: 1, createdAt: 1 });
        if (kind === refunded) await ctx.db.insert('orderRefunds', {
          orderId, lineId, amount: unitPrice, currency: 'THB', method: 'cash', reason: 'Returned', idempotencyKey: `refund:${lineId}`,
          createdBy: 'issuer|admin', createdByEmail: 'admin@example.com', createdAt: 1, businessDate: '2026-11-07',
        });
      }
      return creditTerms(ctx, { booking: null, order: (await ctx.db.get(orderId))! }, PROGRAMME_DEFAULTS, { kind: 'partner', affiliateId: driver }, 200_000);
    });
    // Extras refunded: the ฿2,000 left is all spa, ฿1,869.16 before VAT, 10% = ฿186.92.
    expect(await terms('extra')).toMatchObject({
      expected: 18_692, parts: [{ category: 'spa', net: 200_000, amount: 18_692 }, { category: 'dining', net: 0, amount: 0 }],
    });
    // Massage refunded: the money left is dining, which drivers don't earn on.
    expect(await terms('service')).toMatchObject({
      expected: 0, parts: [{ category: 'spa', net: 0, amount: 0 }, { category: 'dining', net: 200_000, amount: 0 }],
    });
  });

  it('takes VAT off only lines that carry it', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const terms = await s.t.run(async (ctx: MutationCtx) => {
      const orderId = await insertFixture(ctx, 'orders', {
        status: 'paid', hasItems: true, itemCount: 2, total: 207_000, currency: 'THB', revision: 1, createdBy: 'admin@example.com', createdAt: 1, updatedAt: 1, paidAt: 1,
        affiliateSnapshot: frozenSnapshot(anna, 'desk'),
      });
      await insertFixture(ctx, 'orderLines', { orderId, kind: 'room', name: 'Room', unitPrice: 107_000, currency: 'THB', qty: 1, createdAt: 1 });
      await insertFixture(ctx, 'orderLines', { orderId, kind: 'stay_addon', name: 'Boat trip', unitPrice: 100_000, currency: 'THB', qty: 1, vatProfile: 'exempt', createdAt: 1 });
      return creditTerms(ctx, { booking: null, order: (await ctx.db.get(orderId))! }, PROGRAMME_DEFAULTS, { kind: 'partner', affiliateId: anna }, 207_000);
    });
    // Desk stays 5% of ฿2,000: the ฿1,070 room less its ฿70 VAT and the VAT-exempt ฿1,000 trip in full.
    expect(terms).toMatchObject({ expected: 10_000, parts: [{ category: 'stays', net: 207_000, amount: 10_000 }] });
  });

  it('splits a mixed order into spa and dining at each category’s rate', async () => {
    const s = await setup();
    const anna = await s.partner('anna', 'desk');
    const settings = structuredClone(PROGRAMME_DEFAULTS);
    settings.partners.overrides = [{ affiliateId: anna, category: 'dining', rate: PERCENT(500) }];
    const terms = await s.t.run(async (ctx: MutationCtx) => {
      const orderId = await insertFixture(ctx, 'orders', {
        status: 'paid', hasItems: true, itemCount: 3, total: 160_000, currency: 'THB', revision: 1, createdBy: 'admin@example.com', createdAt: 1, updatedAt: 1, paidAt: 1,
        affiliateSnapshot: frozenSnapshot(anna, 'desk'),
      });
      for (const [kind, name, unitPrice] of [['service', 'Massage', 100_000], ['extra', 'Lunch', 50_000], ['package', 'Spa pass', 10_000]] as const)
        await insertFixture(ctx, 'orderLines', { orderId, kind, name, unitPrice, currency: 'THB', qty: 1, createdAt: 1 });
      // A package earns no partner credit, so the order's credit money is the other ฿1,500.
      return creditTerms(ctx, { booking: null, order: (await ctx.db.get(orderId))! }, settings, { kind: 'partner', affiliateId: anna }, 150_000);
    });
    expect(terms.parts).toEqual([
      { category: 'spa', net: 100_000, rate: PERCENT(1000), amount: commissionFor(PERCENT(1000), basisAmount(100_000, 'net')) },
      { category: 'dining', net: 50_000, rate: PERCENT(500), amount: commissionFor(PERCENT(500), basisAmount(50_000, 'net')) },
    ]);
    expect(terms.expected).toBe(terms.parts[0]!.amount + terms.parts[1]!.amount);
  });
});
