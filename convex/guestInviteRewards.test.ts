// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import { captureAffiliateSnapshot, capturedInvite, snapshotRefers, syncAffiliateCredit } from './marketing/model';
import schema from './schema';
import { addMonths } from './shared/membership';
import { PROGRAMME_DEFAULTS, type ProgrammeSettings } from './shared/referralProgram';
import { DAY_MS, resortMidnight, resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

/**
 * Guest invites wired to the programme. Settings drive the friend offers and who may
 * invite; referred sales capture the invite; the release sweep turns guest rewards into resort credit
 * and takes back what is left when a friend's sale is refunded.
 */

const modules = import.meta.glob('./**/*.ts');
const START = Date.parse('2026-11-07T10:00:00Z');
/** Fixture stays check out on 12 November; the sweep sees them complete from the next resort day. */
const AFTER_STAY = Date.parse('2026-11-13T03:00:00Z');
let clock = START;

beforeEach(() => {
  clock = START;
  // Scheduled follow-ups (the next sweep phase, value refreshes) stay queued; tests run phases themselves.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.stubEnv('SITE_URL', 'https://example.com');
  vi.stubEnv('GUEST_INVITES_ENABLED', 'true');
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const identity = (name: string, email: string) => ({
  tokenIdentifier: `https://clerk.test|${name}`, subject: name, issuer: 'https://clerk.test', email, emailVerified: true,
});
type Guest = { name: string; email: string; phone: string };

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  const branchId = await t.run(ctx => seedTestBranch(ctx));
  const propertyId = await t.run(ctx => ctx.db.insert('properties', {
    slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 450_000, currency: 'THB', maxGuests: 2,
    bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
  }));
  const mali = { name: 'Mali Srisuk', email: 'mali@example.com', phone: '+66 81 111 0000' };
  const maliId = await t.run(ctx => ctx.db.insert('customers', {
    name: mali.name, email: mali.email, emailNormalized: mali.email, phone: mali.phone, phoneDigits: '66811110000', revision: 0,
    createdBy: 'owner@example.com', createdAt: START - 400 * DAY_MS, updatedAt: START - 400 * DAY_MS,
  }));
  const maliGuest = t.withIdentity(identity('mali', mali.email));
  expect(await maliGuest.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked' });
  /** Mali's completed stay: a visit that makes her eligible under the default `stayed` rule. */
  const pastStay = () => t.run(ctx => insertFixture(ctx, 'bookings', {
    propertyId, guestName: mali.name, guestPhone: mali.phone, guestEmail: mali.email, guests: 2, nights: 2,
    subtotal: 900_000, discountAmount: 0, total: 900_000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: START - 60 * DAY_MS,
    confirmationCode: 'PAST-MALI', checkIn: '2026-09-01', checkOut: '2026-09-03',
    customerId: maliId, customerLink: { source: 'staff' as const, at: START - 60 * DAY_MS, by: 'owner@example.com' },
  }));
  const inviter = async () => {
    await pastStay();
    return (await maliGuest.mutation(api.marketing.invites.ensureMine, {}))!.code;
  };

  const settings = () => owner.query(api.marketing.program.current, {});
  const saveSettings = async (edit: (settings: ProgrammeSettings) => void, effectiveFrom?: string) => {
    const now = await settings();
    const next = structuredClone(now.settings);
    edit(next);
    return owner.mutation(api.marketing.program.save, {
      expectedVersion: now.version, expectedInForce: now.inForceVersion, settings: next, reason: 'Test change', ...(effectiveFrom ? { effectiveFrom } : {}),
    });
  };
  const systemCoupons = () => t.run(async ctx => (await ctx.db.query('coupons').take(50)).filter(coupon => coupon.system === 'invite'));
  /** The rules each system coupon sells under now, by category. */
  const offerRules = () => t.run(async ctx => {
    const rules: Record<string, Doc<'couponVersions'> & { status: string }> = {};
    for (const coupon of (await ctx.db.query('coupons').take(50)).filter(row => row.system === 'invite')) {
      const version = await ctx.db.query('couponVersions')
        .withIndex('by_coupon_and_version', q => q.eq('couponId', coupon._id).eq('version', coupon.currentVersion)).unique();
      rules[coupon.inviteCategory!] = { ...version!, status: coupon.status };
    }
    return rules;
  });

  /** The guest booking form (source `web`), paid at the desk. */
  const webBook = (guest: Guest, couponCode: string, extra: { visitorKey?: string; checkIn?: string; checkOut?: string; couponVia?: 'link' | 'typed' } = {}) =>
    t.mutation(api.bookings.bookings.create, {
      propertySlug: 'villa', guestName: guest.name, guestPhone: guest.phone, guestEmail: guest.email, guests: 2, couponCode,
      checkIn: extra.checkIn ?? '2026-11-20', checkOut: extra.checkOut ?? '2026-11-22', ...(extra.visitorKey ? { marketing: { visitorKey: extra.visitorKey } } : {}),
      ...(extra.couponVia ? { couponVia: extra.couponVia } : {}),
    });
  const booking = async (id: Id<'bookings'>) => (await t.run(ctx => ctx.db.get(id)))!;
  const credit = (bookingId: Id<'bookings'>) =>
    t.run(async ctx => (await ctx.db.query('affiliateCredits').withIndex('by_sourceKey', q => q.eq('sourceKey', `booking:${bookingId}`)).unique())!);
  const lines = (creditId?: Id<'affiliateCredits'>) =>
    t.run(async ctx => (await ctx.db.query('referralLedger').take(200)).filter(line => !creditId || line.creditId === creditId));
  const vouchers = () => t.run(async ctx => (await ctx.db.query('vouchers').take(100)).filter(voucher => voucher.source.kind === 'referral'));
  /** Guest lines the issue sweep still reads (no voucher, not settled). */
  const unsettled = () => t.run(ctx => ctx.db.query('referralLedger')
    .withIndex('by_payeeKind_and_voucherId_and_settledAt', q => q.eq('payeeKind', 'guest').eq('voucherId', undefined).eq('settledAt', undefined)).take(100));
  const inviterRow = () => t.run(async ctx => (await ctx.db.query('referralInviters').withIndex('by_customerId', q => q.eq('customerId', maliId)).first())!);

  const campaign = await owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  /** An active desk partner whose canonical link this visitor clicked. */
  const partnerClick = async (slug: string, visitorKey: string) => {
    const affiliateId = await owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: slug, slug, campaignId: campaign, contactEmail: `${slug}@example.com` });
    await owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId, status: 'active' });
    await t.run(ctx => ctx.db.patch(affiliateId, { partnerType: 'desk' }));
    const row = (await owner.query(api.marketing.affiliates.listAffiliates, {})).rows.find(r => r._id === affiliateId)!;
    await t.run(ctx => ctx.db.insert('marketingSessions', { visitorKey, linkId: row.canonicalLinkId!, campaignId: campaign, landingPath: '/booking', startedAt: Date.now() - 1000 }));
    return affiliateId;
  };

  let friends = 0;
  /**
   * A paid two-night stay (10–12 November) by a new friend who came on Mali's invite link: captured as
   * every sale path captures it, then the credit sync the money commands run.
   */
  const referred = (name: string) => t.run(async (ctx: MutationCtx) => {
    friends += 1;
    const email = `friend${friends}@example.com`;
    const affiliateSnapshot = await captureAffiliateSnapshot(ctx, {
      guestEmail: email, guestPhone: `+66 82 000 00${String(friends).padStart(2, '0')}`, staff: false,
      invite: { customerId: maliId, code: 'MALI42', firstName: 'Mali', via: 'link', eligible: true },
    });
    const bookingId = await insertFixture(ctx, 'bookings', {
      propertyId, guestName: name, guestEmail: email, guestPhone: '0812345678', guests: 2, nights: 2,
      subtotal: 200_000, discountAmount: 0, total: 200_000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now(),
      checkIn: '2026-11-10', checkOut: '2026-11-12', affiliateSnapshot,
    });
    await syncAffiliateCredit(ctx, { bookingId });
    return bookingId;
  });
  /** Money returned to the friend, then the credit sync the booking money commands run. */
  const refund = (bookingId: Id<'bookings'>, amount: number) => t.run(async (ctx: MutationCtx) => {
    const row = (await ctx.db.get(bookingId))!;
    const amountRefunded = row.amountRefunded + amount;
    await ctx.db.patch(bookingId, { amountRefunded, ...(amountRefunded >= row.amountPaid ? { paymentStatus: 'refunded' as const } : {}) });
    await syncAffiliateCredit(ctx, { bookingId });
  });
  /** The hourly job, every phase: activation and completion, release, then resort credit. */
  const sweep = async (at = clock) => {
    for (const phase of ['complete', 'release', 'issue'] as const) await t.mutation(internal.marketing.referralLedger.release, { phase, cursor: null, sweepAt: at });
  };
  /** Checked out, then past the release days: rewards earned and issued. */
  const releaseAll = async () => {
    clock = AFTER_STAY;
    await sweep();
    const due = Math.max(...(await t.run(ctx => ctx.db.query('affiliateCredits').take(100))).map(row => row.releaseAt ?? 0));
    clock = due;
    await sweep();
  };
  return {
    t, owner, branchId, propertyId, mali, maliId, maliGuest, pastStay, inviter, settings, saveSettings, systemCoupons, offerRules,
    webBook, booking, credit, lines, vouchers, unsettled, inviterRow, partnerClick, referred, refund, sweep, releaseAll,
  };
}

describe('the programme drives the friend offers', () => {
  it('re-versions the system coupons on save, on undo and when a scheduled version starts', async () => {
    const s = await setup();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    expect(await s.offerRules()).toMatchObject({
      stays: { version: 1, benefit: { kind: 'fixed', amount: 50_000 }, minNights: 2, newGuest: 'no_record', status: 'active' },
      spa: { version: 1, benefit: { kind: 'percent', percent: 1500 }, newGuest: 'no_record', status: 'active' },
    });

    // A richer stays offer and the looser new-guest rule: every offer gets a new version at once.
    const { version } = await s.saveSettings(x => {
      x.invites.offers = x.invites.offers.map(offer => offer.category === 'stays' ? { ...offer, benefit: { kind: 'fixed', amount: 80_000 } } : offer);
      x.invites.newGuestStrict = false;
    });
    expect(await s.offerRules()).toMatchObject({
      stays: { version: 2, benefit: { kind: 'fixed', amount: 80_000 }, newGuest: 'no_booking' },
      spa: { version: 2, benefit: { kind: 'percent', percent: 1500 }, newGuest: 'no_booking' },
    });

    // Undo puts the earlier rules back on a new version (redemptions keep the version they used).
    await s.owner.mutation(api.marketing.program.undo, { version });
    expect(await s.offerRules()).toMatchObject({
      stays: { version: 3, benefit: { kind: 'fixed', amount: 50_000 }, newGuest: 'no_record' },
      spa: { version: 3, newGuest: 'no_record' },
    });

    // A money change dated tomorrow waits for the hourly sweep after midnight.
    const tomorrow = '2026-11-08';
    expect(resortTodayIso(START)).toBe('2026-11-07');
    await s.saveSettings(x => { x.invites.offers = x.invites.offers.filter(offer => offer.category !== 'spa'); }, tomorrow);
    await s.sweep(resortMidnight(tomorrow) - 1);
    expect(await s.offerRules()).toMatchObject({ stays: { version: 3 }, spa: { version: 3, status: 'active' } });
    clock = resortMidnight(tomorrow);
    await s.sweep();
    expect(await s.offerRules()).toMatchObject({ stays: { version: 3, status: 'active' }, spa: { version: 3, status: 'paused' } });

    // Invites off: no friend offer sells, and links resolve to nothing.
    const code = await s.inviter();
    await s.saveSettings(x => { x.invites.on = false; });
    expect((await s.systemCoupons()).map(coupon => coupon.status)).toEqual(['paused', 'paused']);
    expect(await s.t.query(api.marketing.invites.resolve, { code })).toBeNull();
  });

  it('resolves a link with how long the friend has to book and the share buttons in force', async () => {
    const s = await setup();
    const code = await s.inviter();
    await s.saveSettings(x => {
      x.invites.bookWithinDays = 14;
      x.invites.channels = ['line', 'copy'];
    });
    expect(await s.t.query(api.marketing.invites.resolve, { code })).toMatchObject({ firstName: 'Mali', bookWithinDays: 14, channels: ['line', 'copy'] });
  });
});

describe('who may invite', () => {
  const mine = (s: Awaited<ReturnType<typeof setup>>) => s.maliGuest.query(api.marketing.invites.mine, {});

  it('follows `who`: a completed stay, an active membership, or a tier at least the one set', async () => {
    const s = await setup();
    expect(await mine(s)).toMatchObject({ eligible: false, reason: 'no_completed_stay', terms: { who: 'stayed' } });

    // Members: a paid membership running today, with or without a stay.
    await s.saveSettings(x => { x.invites.who = 'members'; });
    expect(await mine(s)).toMatchObject({ eligible: false, reason: 'not_member', terms: { who: 'members' } });
    expect(await s.maliGuest.mutation(api.marketing.invites.ensureMine, {})).toBeNull();
    const planId = await s.owner.mutation(api.pos.memberships.createPlan, {
      name: 'Gold', price: 300_000, durationMonths: 12, discountPercent: 1000, categories: ['services'],
    });
    await s.t.run(async ctx => {
      const orderId = await insertFixture(ctx, 'orders', {
        customerId: s.maliId, status: 'paid', hasItems: true, itemCount: 1, total: 300_000, currency: 'THB', revision: 1,
        createdBy: 'owner@example.com', createdAt: START, updatedAt: START, paidAt: START,
      });
      const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Gold', qty: 1, unitPrice: 300_000, currency: 'THB', createdAt: START, membershipPlanId: planId });
      const today = resortTodayIso(START);
      await ctx.db.insert('customerMemberships', {
        customerId: s.maliId, planId, name: 'Gold', price: 300_000, durationMonths: 12, discountPercent: 1000, categories: ['services'],
        startsOn: today, endsOn: addMonths(today, 12), orderId, lineId, soldAt: START, soldBy: 'owner@example.com',
      });
    });
    expect(await mine(s)).toMatchObject({ eligible: true });
    const code = (await s.maliGuest.mutation(api.marketing.invites.ensureMine, {}))!.code;
    expect(await mine(s)).toMatchObject({ eligible: true, code });

    // Tier: Gold or above (the default tier). Narrowing `who` stops new codes only: Mali, a Silver guest,
    // keeps hers, sees it and it still works.
    await s.saveSettings(x => { x.invites.who = 'tier'; });
    const silver = (customerId: Id<'customers'>) => s.t.run(ctx => ctx.db.insert('customerMetrics', {
      customerId, active: true, stale: false, computedAt: START, spend: 0, basis: 0, partial: false, otherCurrency: false,
      tier: 'silver', vip: false, stays: 0, autoStays: 0, visitDays: 0, checkedIn: false, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0,
    }));
    await silver(s.maliId);
    expect(await mine(s)).toMatchObject({ eligible: true, code, terms: { who: 'tier', tier: 'gold' } });
    expect(await s.maliGuest.mutation(api.marketing.invites.ensureMine, {})).toEqual({ code, path: `/i/${code}` });
    expect(await s.t.query(api.marketing.invites.resolve, { code })).toMatchObject({ firstName: 'Mali' });

    // A Silver guest without a code gets none until their tier is Gold or above.
    const ployId = await s.t.run(ctx => ctx.db.insert('customers', {
      name: 'Ploy Chai', email: 'ploy@example.com', emailNormalized: 'ploy@example.com', revision: 0,
      createdBy: 'owner@example.com', createdAt: START - 400 * DAY_MS, updatedAt: START - 400 * DAY_MS,
    }));
    const ploy = s.t.withIdentity(identity('ploy', 'ploy@example.com'));
    expect(await ploy.mutation(api.pos.guestAccount.claim, {})).toMatchObject({ status: 'linked' });
    const metrics = await silver(ployId);
    expect(await ploy.query(api.marketing.invites.mine, {})).toMatchObject({ eligible: false, reason: 'below_tier' });
    expect(await ploy.query(api.marketing.invites.mine, {})).not.toHaveProperty('code');
    expect(await ploy.mutation(api.marketing.invites.ensureMine, {})).toBeNull();
    await s.t.run(ctx => ctx.db.patch(metrics, { tier: 'platinum' }));
    expect(await ploy.mutation(api.marketing.invites.ensureMine, {})).toMatchObject({ code: expect.stringMatching(/^PLOY/) });

    // Invites off wins over everything else.
    await s.saveSettings(x => { x.invites.on = false; });
    expect(await mine(s)).toMatchObject({ enabled: true, eligible: false, reason: 'invites_off' });
  });
});

describe('capture', () => {
  it('passes the invite, re-checked, and the guest phone from the booking form to the sale’s credit', async () => {
    const s = await setup();
    const code = await s.inviter();
    const nok = { name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' };
    const { bookingId } = await s.webBook(nok, code.toLowerCase());
    const stay = await s.booking(bookingId);
    expect(stay.affiliateSnapshot).toMatchObject({
      flags: [], candidates: [], invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed', eligible: true },
    });
    expect(await s.credit(bookingId)).toMatchObject({
      stage: 'tracked', payee: { kind: 'guest', customerId: s.maliId }, inviterCustomerId: s.maliId,
    });

    // The re-check at capture: the inviter herself (by phone, however written) is not eligible, with the reason.
    const rules = { newGuest: 'no_record' as const, onePerGuest: true };
    const recheck = (guest: { emailNormalized?: string; phoneDigits?: string }) => s.t.run(ctx => capturedInvite(ctx, {
      invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'typed' }, version: rules, guest,
    }));
    expect(await recheck({ emailNormalized: 'someone@example.com', phoneDigits: '0811110000' }))
      .toEqual({ customerId: s.maliId, code, firstName: 'Mali', via: 'typed', eligible: false, reason: 'own_invite' });
    expect(await recheck({ emailNormalized: 'new@example.com', phoneDigits: '0899999999' })).toMatchObject({ eligible: true });
    expect(await recheck({ emailNormalized: 'new@example.com', phoneDigits: '0899999999' })).not.toHaveProperty('reason');
  });

  it('counts an invite-only sale as referred for payment corrections only while the programme is on', async () => {
    const invite = { customerId: 'customer' as Id<'customers'>, code: 'MALI42', firstName: 'Mali', via: 'link' as const, eligible: true };
    expect(snapshotRefers(undefined)).toBe(false);
    expect(snapshotRefers({ capturedAt: 1, candidates: [], flags: [] })).toBe(false);
    expect(snapshotRefers({ capturedAt: 1, candidates: [], flags: [], invite })).toBe(true);
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
    expect(snapshotRefers({ capturedAt: 1, candidates: [], flags: [], invite })).toBe(false);
  });
});

describe('who gets the sale: partner or invite', () => {
  const visitor = (n: number) => `mv_${String(n).repeat(32)}`;

  it('a partner link beats an invite link; a typed invite is a code and beats a partner link; conflicts can go to review', async () => {
    const s = await setup();
    const code = await s.inviter();
    const anna = await s.partnerClick('anna', visitor(1));

    // Invite by link + partner link: the claim order (code, partner, invite) picks the partner, flagged.
    const viaLink = await s.t.run(ctx => captureAffiliateSnapshot(ctx, {
      guestEmail: 'dao@example.com', guestPhone: '+66 85 555 6666', staff: false, marketing: { visitorKey: visitor(1) },
      invite: { customerId: s.maliId, code, firstName: 'Mali', via: 'link', eligible: true },
    }));
    expect(viaLink).toMatchObject({ affiliateId: anna, flags: ['affiliate_conflict'], invite: { via: 'link' } });

    // A friend who types the invite code after clicking Anna's link: the code wins, the conflict is flagged.
    const typed = (await s.webBook({ name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' }, code, { visitorKey: visitor(1) })).bookingId;
    expect(await s.credit(typed)).toMatchObject({
      stage: 'tracked', prepicked: true, payee: { kind: 'guest', customerId: s.maliId }, snapshot: { flags: ['affiliate_conflict'] },
    });
    expect((await s.credit(typed)).affiliateId).toBeUndefined();

    // Conflicts to review: nobody is pre-picked.
    await s.saveSettings(x => { x.attribution.conflicts = 'review'; });
    await s.partnerClick('bob', visitor(2));
    const reviewed = (await s.webBook({ name: 'Pim Friend', email: 'pim@example.com', phone: '+66 84 444 5555' }, code, { visitorKey: visitor(2), checkIn: '2026-12-01', checkOut: '2026-12-03' })).bookingId;
    expect(await s.credit(reviewed)).toMatchObject({ stage: 'review', state: 'pending', snapshot: { flags: ['affiliate_conflict'] } });
  });

  it('records an invite the booking form pre-filled from its link as a link, so a partner link wins under the default order', async () => {
    const s = await setup();
    const code = await s.inviter();
    const anna = await s.partnerClick('anna', visitor(3));
    // The friend came on Mali's invite link, then on Anna's: the form sends the pre-filled code as `link`.
    const linked = (await s.webBook({ name: 'Dao Friend', email: 'dao@example.com', phone: '+66 85 555 6666' }, code, { visitorKey: visitor(3), couponVia: 'link' })).bookingId;
    expect((await s.booking(linked)).promotion).toMatchObject({ code, invite: { customerId: s.maliId, via: 'link' } });
    expect(await s.credit(linked)).toMatchObject({
      stage: 'tracked', prepicked: true, affiliateId: anna, payee: { kind: 'partner', affiliateId: anna },
      snapshot: { flags: ['affiliate_conflict'], invite: { via: 'link', eligible: true } },
    });

    // The same code typed by the friend is a code: it beats the partner link.
    const typed = (await s.webBook({ name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' }, code, { visitorKey: visitor(3), couponVia: 'typed', checkIn: '2026-12-01', checkOut: '2026-12-03' })).bookingId;
    expect(await s.credit(typed)).toMatchObject({ payee: { kind: 'guest', customerId: s.maliId }, snapshot: { invite: { via: 'typed' } } });
  });
});

describe('resort credit for the inviting guest', () => {
  const issued = (s: Awaited<ReturnType<typeof setup>>) => s.vouchers().then(rows => rows.map(row => ({
    creditId: row.source.kind === 'referral' ? row.source.creditId : null, faceValue: row.faceValue, goodwill: row.goodwillBalance,
    expiresAt: row.effectiveExpiresAt, status: row.status, customerId: row.customerId,
  })));

  it('issues each released reward as a voucher that runs validMonths from release, and marks the credit paid', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    await s.saveSettings(x => { x.invites.validMonths = 6; });
    const bookingId = await s.referred('Nok Friend');
    clock = AFTER_STAY;
    await s.sweep();
    const held = await s.credit(bookingId);
    expect(held).toMatchObject({ stage: 'on_hold', releaseAt: resortMidnight('2026-11-12') + 7 * DAY_MS });
    expect(await s.vouchers()).toEqual([]);

    // Issued an hour after the release date: validMonths from the day it is issued.
    clock = held.releaseAt! + 3_600_000;
    await s.sweep();
    const expiresAt = resortMidnight(addMonths(resortTodayIso(held.releaseAt!), 6));
    expect(resortTodayIso(expiresAt)).toBe('2027-05-19');
    expect(await issued(s)).toEqual([{ creditId: held._id, faceValue: 50_000, goodwill: 50_000, expiresAt, status: 'active', customerId: s.maliId }]);
    const row = await s.credit(bookingId);
    expect(row.stage).toBe('paid');
    const [earn] = await s.lines(row._id);
    expect(earn).toMatchObject({ kind: 'earn', amount: 50_000, payeeKind: 'guest', customerId: s.maliId, voucherId: expect.any(String) });

    // The next sweeps find nothing left to issue.
    await s.sweep(clock + 3_600_000);
    expect(await s.vouchers()).toHaveLength(1);
    // Mali sees it in her Wallet.
    const wallet = await s.maliGuest.query(api.pos.guestAccount.wallet, { today: resortTodayIso(clock) });
    expect(wallet!.items).toEqual([expect.objectContaining({ kind: 'voucher', label: 'Resort credit · from invites', balance: 50_000, expiresAt })]);
  });

  it('issues the milestone bonus as its own voucher and nothing for a reward over the yearly cap', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    await s.saveSettings(x => { x.invites.capPerYear = 3; });
    const ids: Id<'bookings'>[] = [];
    for (const name of ['Nok Friend', 'Dao Friend', 'Pim Friend', 'Lek Friend']) ids.push(await s.referred(name));
    await s.releaseAll();
    const credits = await Promise.all(ids.map(id => s.credit(id)));
    expect(credits.map(row => row.stage)).toEqual(['paid', 'paid', 'paid', 'void']);
    const rewards = (await issued(s)).map(row => [credits.findIndex(c => c._id === row.creditId) + 1, row.faceValue]);
    expect(rewards).toEqual([[1, 50_000], [2, 50_000], [3, 50_000], [3, 100_000]]);
    // The capped ฿0 line has nothing to issue: it stays without a voucher.
    const capped = await s.lines(credits[3]!._id);
    expect(capped).toMatchObject([{ kind: 'earn', amount: 0, note: 'cap_reached' }]);
    expect(capped[0]!.voucherId).toBeUndefined();

    // What Mali sees: first letters only, the cap and the milestone, credit given.
    const view = (await s.maliGuest.query(api.marketing.invites.myFriends, {}))!;
    expect(view.friends.map(friend => [friend.initial, friend.step, friend.rewardState])).toEqual([
      ['L', 'stayed', 'capped'], ['P', 'credit', 'added'], ['D', 'credit', 'added'], ['N', 'credit', 'added'],
    ]);
    expect(view).toMatchObject({
      rewarded: 3, rewardsThisYear: 3, capPerYear: 3, milestones: [{ friends: 3, bonus: 100_000, reached: true }],
      credit: { given: 250_000, used: 0, validMonths: 12, usableAt: ['spa', 'dining'] },
    });
  });

  it('takes back only the unspent credit when a friend’s stay is refunded after it was issued', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    const bookingId = await s.referred('Nok Friend');
    await s.releaseAll();
    const [voucher] = await s.vouchers();
    // Mali spent ฿300 of it at the spa (as Checkout leaves the balance).
    await s.t.run(ctx => ctx.db.patch(voucher!._id, { goodwillBalance: 20_000 }));

    await s.refund(bookingId, 200_000);
    const row = await s.credit(bookingId);
    expect(row.stage).toBe('paid');
    expect((await s.lines(row._id)).map(line => [line.kind, line.amount, line.note ?? null])).toEqual([['earn', 50_000, null], ['reversal', -50_000, 'sale_closed']]);
    await s.sweep(clock + 3_600_000);
    expect(await s.t.run(ctx => ctx.db.get(voucher!._id))).toMatchObject({ goodwillBalance: 0, status: 'revoked' });
    const entries = await s.t.run(ctx => ctx.db.query('voucherEntries').withIndex('by_voucherId_and_createdAt', q => q.eq('voucherId', voucher!._id)).collect());
    expect(entries.map(entry => [entry.kind, entry.before.goodwill, entry.after.goodwill])).toEqual([['issue', 0, 50_000], ['revoke', 20_000, 0]]);
    // Every line now points at the voucher, so later sweeps leave it alone.
    expect((await s.lines(row._id)).every(line => line.voucherId === voucher!._id)).toBe(true);
    const changes = await s.t.run(async ctx => (await ctx.db.query('affiliateCreditChanges').take(100)).filter(change => change.creditId === row._id));
    expect(changes[changes.length - 1]!.reason).toBe('Resort credit taken back: ฿200 · Already spent, owed from the next invite credit: ฿300');

    // Credit from invites counts what Mali kept: ฿500 issued, ฿200 taken back (the ฿300 she spent stays hers).
    expect((await s.maliGuest.query(api.marketing.invites.myFriends, {}))!.credit).toMatchObject({ given: 30_000, used: 30_000 });
    expect(await s.owner.query(api.marketing.invites.programmeSummary, { period: 'month' })).toMatchObject({ creditGiven: 30_000 });
    expect(await s.inviterRow()).toMatchObject({ creditOwed: 30_000 });
  });

  it('runs credit approved late from Review for validMonths from the day it is issued', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    const bookingId = await s.referred('Nok Friend');
    // A check sent the sale to Review; nothing moves until staff decide.
    await s.t.run(async ctx => ctx.db.patch((await ctx.db.query('affiliateCredits').first())!._id, { stage: 'review', state: 'pending' }));
    clock = AFTER_STAY;
    await s.sweep();
    expect((await s.credit(bookingId)).stage).toBe('review');

    // Approved three months after its release date passed: released and issued at once, for the full 12 months.
    clock = Date.parse('2027-02-15T03:00:00Z');
    const pending = await s.credit(bookingId);
    await s.owner.mutation(api.marketing.commands.reviewCredit.reviewCredit, { creditId: pending._id, decision: 'approved', reason: 'Checked', expectedRevision: pending.revision });
    expect((await s.credit(bookingId)).releaseAt!).toBeLessThan(clock);
    await s.sweep();
    expect((await s.credit(bookingId)).stage).toBe('paid');
    const [voucher] = await s.vouchers();
    expect(resortTodayIso(voucher!.effectiveExpiresAt!)).toBe('2028-02-15');
  });

  it('owes spent credit a refund could not take back, and takes it off the next invite credit', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    const ids: Id<'bookings'>[] = [];
    for (const name of ['Nok Friend', 'Dao Friend', 'Pim Friend']) ids.push(await s.referred(name));
    await s.releaseAll();
    expect((await s.vouchers()).map(row => row.faceValue)).toEqual([50_000, 50_000, 50_000, 100_000]);
    // Mali spends the whole ฿1,000 milestone bonus; then the third friend is refunded in full.
    const bonus = (await s.vouchers()).find(row => row.faceValue === 100_000)!;
    await s.t.run(ctx => ctx.db.patch(bonus._id, { goodwillBalance: 0 }));
    await s.refund(ids[2]!, 200_000);
    await s.sweep(clock + 3_600_000);
    // The third reward (unspent) is taken back; the spent bonus can't be, so Mali owes it.
    const onCredit = async (bookingId: Id<'bookings'>) => {
      const creditId = (await s.credit(bookingId))._id;
      return (await s.vouchers()).filter(row => row.source.kind === 'referral' && row.source.creditId === creditId);
    };
    expect((await onCredit(ids[2]!)).map(row => [row.faceValue, row.goodwillBalance, row.status])).toEqual([[50_000, 0, 'revoked'], [100_000, 0, 'active']]);
    expect(await s.inviterRow()).toMatchObject({ creditOwed: 100_000 });
    // Staff see it on the customer's profile.
    expect((await s.owner.query(api.marketing.invites.forCustomer, { customerId: s.maliId }))?.inviter).toMatchObject({ creditOwed: 100_000 });

    // A new third friend earns the reward and the bonus again: ฿1,500 less the ฿1,000 owed.
    const fourth = await s.referred('Lek Friend');
    await s.sweep();
    const row = await s.credit(fourth);
    expect(row.stage).toBe('paid');
    expect((await s.lines(row._id)).map(line => [line.kind, line.amount])).toEqual([['earn', 50_000], ['milestone', 100_000]]);
    expect((await onCredit(fourth)).map(voucher => voucher.faceValue)).toEqual([50_000]);
    expect(await s.inviterRow()).toMatchObject({ creditOwed: 0 });
    expect((await s.owner.query(api.marketing.invites.forCustomer, { customerId: s.maliId }))?.inviter).toMatchObject({ creditOwed: 0 });
    expect(await s.unsettled()).toEqual([]);
    // Mali's friends: the fourth friend's reward counted (against what she owed).
    const view = (await s.maliGuest.query(api.marketing.invites.myFriends, {}))!;
    expect(view.friends[0]).toMatchObject({ initial: 'L', step: 'credit', rewardState: 'added', reward: 50_000 });
    expect(view.credit).toMatchObject({ given: 50_000 * 2 + 100_000 + 50_000, used: 100_000 });
  });

  it('settles lines with nothing to issue so the sweep stops reading them', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    await s.saveSettings(x => { x.invites.capPerYear = 1; });
    const [first, capped] = [await s.referred('Nok Friend'), await s.referred('Dao Friend')];
    await s.releaseAll();
    expect([(await s.credit(first)).stage, (await s.credit(capped)).stage]).toEqual(['paid', 'void']);
    // The ฿0 capped line has no voucher: settled, out of the sweep's range.
    expect(await s.lines((await s.credit(capped))._id)).toMatchObject([{ kind: 'earn', amount: 0, note: 'cap_reached', settledAt: expect.any(Number) }]);
    expect(await s.unsettled()).toEqual([]);
  });

  it('ends a reward reversed before it was issued void, its lines settled', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    const bookingId = await s.referred('Nok Friend');
    clock = AFTER_STAY;
    await s.sweep();
    clock = (await s.credit(bookingId)).releaseAt! + 1;
    // Released (payable, with its earn line), then refunded before the issue phase ran.
    for (const phase of ['complete', 'release'] as const) await s.t.mutation(internal.marketing.referralLedger.release, { phase, cursor: null, sweepAt: clock });
    expect(await s.credit(bookingId)).toMatchObject({ stage: 'payable' });
    await s.refund(bookingId, 200_000);
    await s.sweep();
    const row = await s.credit(bookingId);
    expect(row.stage).toBe('void');
    expect((await s.lines(row._id)).map(line => [line.kind, line.amount, line.voucherId ?? null, typeof line.settledAt])).toEqual([
      ['earn', 50_000, null, 'number'], ['reversal', -50_000, null, 'number'],
    ]);
    expect(await s.vouchers()).toEqual([]);
    expect(await s.unsettled()).toEqual([]);
    expect((await s.maliGuest.query(api.marketing.invites.myFriends, {}))!.friends).toMatchObject([{ step: 'cancelled', rewardState: 'cancelled' }]);
  });

  it('holds a blocked inviter’s rewards not yet issued and releases them when unblocked; issued credit stays', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    await s.referred('Nok Friend');
    await s.releaseAll();
    const [issuedBefore] = await s.vouchers();
    const inviterId = (await s.inviterRow())._id;
    await s.owner.mutation(api.marketing.invites.setInviterStatus, { inviterId, status: 'blocked', reason: 'Invites to her own other numbers' });

    const second = await s.referred('Dao Friend');
    await s.sweep();
    expect(await s.credit(second)).toMatchObject({ stage: 'payable' });
    expect(await s.vouchers()).toEqual([expect.objectContaining({ _id: issuedBefore!._id, status: 'active', goodwillBalance: 50_000 })]);
    expect((await s.maliGuest.query(api.marketing.invites.myFriends, {}))!.friends[0]).toMatchObject({ initial: 'D', rewardState: 'waiting' });

    await s.owner.mutation(api.marketing.invites.setInviterStatus, { inviterId, status: 'active' });
    await s.sweep(clock + 3_600_000);
    expect(await s.credit(second)).toMatchObject({ stage: 'paid' });
    expect((await s.vouchers()).map(row => row.faceValue)).toEqual([50_000, 50_000]);
  });

  it('issues nothing while GUEST_INVITES_ENABLED is off', async () => {
    const s = await setup();
    await s.inviter();
    await s.t.mutation(internal.marketing.invites.ensureDefaults, {});
    await s.referred('Nok Friend');
    vi.stubEnv('GUEST_INVITES_ENABLED', 'false');
    await s.releaseAll();
    expect(await s.vouchers()).toEqual([]);
    expect((await s.lines())[0]!.voucherId).toBeUndefined();
  });
});

describe('reading friends', () => {
  it('shows the inviter first letters and progress only; staff see what was booked, with the operations capability', async () => {
    const s = await setup();
    const code = await s.inviter();
    const nok = { name: 'Nok Friend', email: 'nok@example.com', phone: '+66 82 222 3333' };
    await s.webBook(nok, code);

    const view = (await s.maliGuest.query(api.marketing.invites.myFriends, {}))!;
    expect(view.friends).toHaveLength(1);
    const [friend] = view.friends;
    expect(Object.keys(friend!).sort()).toEqual(['bookedAt', 'id', 'initial', 'kind', 'reward', 'rewardState', 'step']);
    expect(friend).toMatchObject({ initial: 'N', kind: 'stay', step: 'booked', reward: 50_000, rewardState: 'waiting' });
    const text = JSON.stringify(view);
    for (const secret of ['Friend', 'nok@', '2222', '3333', 'Pool Villa']) expect(text).not.toContain(secret);
    // Nobody else's friends: a guest who invited no one sees none.
    const nokGuest = s.t.withIdentity(identity('nok', nok.email));
    expect(await s.t.withIdentity(identity('stranger', 'nobody@example.com')).query(api.marketing.invites.myFriends, {})).toBeNull();
    expect((await nokGuest.query(api.marketing.invites.myFriends, {}))?.friends ?? []).toEqual([]);

    // Staff: the same masked rows plus what was booked, who invited this customer, and pause/block.
    const staff = (await s.owner.query(api.marketing.invites.forCustomer, { customerId: s.maliId }))!;
    expect(staff.friends.friends).toMatchObject([{ initial: 'N', what: 'Pool Villa · 2 nights', stayOn: '2026-11-20' }]);
    expect(JSON.stringify(staff)).not.toContain('Friend');
    expect(staff).toMatchObject({ inviter: { code, status: 'active', creditOwed: 0 }, invitedBy: null, releaseDays: 7, canManage: true });

    // A cashier (no operations capability) can't read it; a guest can't either.
    await s.t.run(ctx => ctx.db.insert('staffGrants', {
      email: 'cashier@example.com', tokenIdentifier: 'issuer|cashier', role: 'cashier', branchIds: [s.branchId], createdAt: 1, updatedAt: 1, updatedByEmail: 'system:test',
    }));
    const cashier = s.t.withIdentity({ tokenIdentifier: 'issuer|cashier', email: 'cashier@example.com', emailVerified: true });
    await expect(cashier.query(api.marketing.invites.forCustomer, { customerId: s.maliId })).rejects.toThrow();
    await expect(s.maliGuest.query(api.marketing.invites.forCustomer, { customerId: s.maliId })).rejects.toThrow();
  });

  it('returns nothing to guests or staff while invites are switched off', async () => {
    const s = await setup();
    await s.inviter();
    vi.stubEnv('GUEST_INVITES_ENABLED', 'false');
    expect(await s.maliGuest.query(api.marketing.invites.myFriends, {})).toBeNull();
    expect(await s.owner.query(api.marketing.invites.forCustomer, { customerId: s.maliId })).toBeNull();
    expect(PROGRAMME_DEFAULTS.invites.on).toBe(true);
  });
});
