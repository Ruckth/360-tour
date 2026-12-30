// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { maskGuestName } from './shared/partnerPortal';
import type { Stage } from './shared/referralLedger';
import type { Category, ProgrammeSettings } from './shared/referralProgram';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
/** 10:00 on 15 December, resort time. */
const NOW = Date.parse('2026-12-15T03:00:00Z');
const DAY = 86_400_000;
let clock = NOW;

beforeEach(() => {
  clock = NOW;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.stubEnv('PARTNER_PORTAL_ENABLED', 'true');
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
  vi.stubEnv('SITE_URL', 'https://resort.example');
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const reasonOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { reason?: string; code?: string } }).data?.reason ?? (error as { data?: { code?: string } }).data?.code ?? String(error);
  }
  return 'ok';
};

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  const campaignId = await owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  let villas = 0;
  const property = (images: string[] = []) => {
    villas += 1;
    return t.run(ctx => ctx.db.insert('properties', {
      slug: `villa-${villas}`, name: `Villa ${villas}`, tagline: '', description: '', pricePerNight: 100_000, currency: 'THB', maxGuests: 4,
      bedrooms: 1, bathrooms: 1, area: 40, images, amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    }));
  };
  /** An active partner signed in to the portal through an invite. */
  const partner = async (slug: string) => {
    const id = await owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: `Partner ${slug}`, slug, campaignId });
    await owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId: id, status: 'active' });
    const { url } = await owner.mutation(api.marketing.commands.createPartnerInvite.createPartnerInvite, { affiliateId: id });
    const as = t.withIdentity({ tokenIdentifier: `issuer|${slug}`, subject: slug });
    await as.mutation(api.auth.partners.claim, { token: url.split('/partners/join/')[1]! });
    return { id, as };
  };
  /** A two-night stay in its own villa, booked by this guest. */
  const book = async (guestName: string) => {
    await property();
    const { bookingId } = await t.mutation(api.bookings.bookings.create, {
      propertySlug: `villa-${villas}`, guestName, guestEmail: `guest${villas}@mail.example`, guestPhone: '+66811112222',
      checkIn: '2027-01-10', checkOut: '2027-01-12', guests: 2,
    });
    return bookingId;
  };
  /** A programme referral for this partner at a chosen stage. */
  const credit = (affiliateId: Id<'marketingAffiliates'>, bookingId: Id<'bookings'>, options: {
    stage: Stage; createdAt?: number; expected?: number; eligibleNet?: number; releaseAt?: number;
    parts?: { category: Category; amount: number }[]; payee?: 'guest';
  }) => t.run(async ctx => {
    const createdAt = options.createdAt ?? clock;
    const parts = (options.parts ?? [{ category: 'stays' as const, amount: options.expected ?? 10_000 }])
      .map(part => ({ ...part, net: part.amount * 10, rate: { kind: 'percent' as const, bps: 1000 } }));
    const payee = options.payee === 'guest'
      ? { kind: 'guest' as const, customerId: await ctx.db.insert('customers', { name: 'Inviter', createdBy: 'test', createdAt, updatedAt: createdAt }) }
      : { kind: 'partner' as const, affiliateId };
    return ctx.db.insert('affiliateCredits', {
      sourceKey: `booking:${bookingId}:${options.stage}:${createdAt}`, bookingId, affiliateId,
      snapshot: { capturedAt: createdAt, candidates: [], affiliateId, flags: [] },
      state: 'pending', eligibleNet: options.eligibleNet ?? 200_000, approvedNet: 0, eligible: true, revision: 1,
      createdAt, updatedAt: createdAt, programVersion: 0, stage: options.stage, payee, parts,
      expected: options.expected ?? parts.reduce((total, part) => total + part.amount, 0),
      ...(options.releaseAt ? { releaseAt: options.releaseAt } : {}),
    });
  });
  const saveSettings = async (edit: (settings: ProgrammeSettings) => void) => {
    const now = await owner.query(api.marketing.program.current, {});
    const next = structuredClone(now.settings);
    edit(next);
    return owner.mutation(api.marketing.program.save, { expectedVersion: now.version, expectedInForce: now.inForceVersion, settings: next, reason: 'Test change' });
  };
  const line = (creditId: Id<'affiliateCredits'>, affiliateId: Id<'marketingAffiliates'>, kind: 'earn' | 'reversal' | 'milestone', amount: number,
    statementId?: Id<'affiliateStatements'>) => t.run(ctx => ctx.db.insert('referralLedger', {
    creditId, payeeKind: 'partner', affiliateId, kind, amount, programVersion: 0, createdAt: clock, actor: 'system', ...(statementId ? { statementId } : {}),
  }));
  const customerPage = async (as: { query: typeof t.query }, numItems: number, cursor: string | null) =>
    as.query(api.marketing.portal.customers, { filter: 'all', paginationOpts: { numItems, cursor } });
  return { t, owner, campaignId, property, partner, book, credit, saveSettings, line, customerPage };
}

describe('partner portal reads', () => {
  it('shows a partner only their own referrals, never another partner’s or a guest inviter’s', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const ben = await s.partner('ben');
    await s.credit(anna.id, await s.book('Somchai Jaidee'), { stage: 'on_hold', expected: 30_000 });
    await s.credit(anna.id, await s.book('Ploy Sriwan'), { stage: 'tracked', expected: 12_000 });
    await s.credit(ben.id, await s.book('Ben Guest'), { stage: 'on_hold', expected: 99_000 });
    // Same partner on the sale, but the commission goes to the guest who invited: not Anna's.
    await s.credit(anna.id, await s.book('Invited Guest'), { stage: 'on_hold', expected: 55_000, payee: 'guest' });

    const annaRows = (await anna.as.query(api.marketing.portal.customers, { filter: 'all', paginationOpts: { numItems: 25, cursor: null } })).page;
    expect(annaRows.map(row => row.commission).sort()).toEqual([12_000, 30_000]);
    const benRows = (await ben.as.query(api.marketing.portal.customers, { filter: 'all', paginationOpts: { numItems: 25, cursor: null } })).page;
    expect(benRows.map(row => row.commission)).toEqual([99_000]);

    const home = await anna.as.query(api.marketing.portal.home, {});
    expect(home.stages).toMatchObject({ onHold: 30_000, bookedAhead: 12_000, payable: 0 });
    expect(home).toMatchObject({ name: 'Partner anna', code: 'ANNA', canonicalPath: '/r/anna', linkActive: true });
    expect(home.recent.map(event => event.kind)).toEqual(['booked', 'booked']);

    // Payable money is the partner's open ledger lines of approved referrals.
    const annaCredit = (await s.t.run(ctx => ctx.db.query('affiliateCredits').collect())).find(row => row.affiliateId === anna.id)!;
    await s.t.run(ctx => ctx.db.patch(annaCredit._id, { stage: 'payable' }));
    await s.t.run(ctx => ctx.db.insert('referralLedger', {
      creditId: annaCredit._id, payeeKind: 'partner', affiliateId: anna.id, kind: 'earn', amount: 8_000, programVersion: 0, createdAt: NOW, actor: 'system',
    }));
    await s.t.run(ctx => ctx.db.insert('referralLedger', {
      creditId: annaCredit._id, payeeKind: 'partner', affiliateId: ben.id, kind: 'earn', amount: 7_000, programVersion: 0, createdAt: NOW, actor: 'system',
    }));
    expect((await anna.as.query(api.marketing.portal.home, {})).stages.payable).toBe(8_000);

    // Nobody signed in, or signed in without a partner binding, reads nothing.
    expect(await reasonOf(s.t.query(api.marketing.portal.home, {}))).not.toBe('ok');
    expect(await reasonOf(s.t.withIdentity({ tokenIdentifier: 'issuer|stranger', subject: 'stranger' }).query(api.marketing.portal.home, {}))).not.toBe('ok');
  });

  it('masks guests as the programme allows: first letter, first name, dates, amounts', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const bookingId = await s.book('Mr Somchai Jaidee');
    await s.credit(anna.id, bookingId, { stage: 'on_hold', expected: 30_000, eligibleNet: 300_000, releaseAt: NOW + 10 * DAY });
    const rows = async () => (await anna.as.query(api.marketing.portal.customers, { filter: 'all', paginationOpts: { numItems: 25, cursor: null } })).page;

    const [masked] = await rows();
    expect(masked).toMatchObject({ guest: 'S***', date: '2026-12-15', holdUntil: '2026-12-25', guestAmount: null, commission: 30_000 });
    expect(masked!.service).toEqual({ kind: 'stay', name: expect.stringMatching(/^Villa \d+$/), nights: 2 });
    const text = JSON.stringify(masked);
    for (const secret of ['Jaidee', 'Somchai', 'mail.example', '+668', '811112222', bookingId]) expect(text).not.toContain(secret);

    await s.saveSettings(x => { x.portal.guestName = 'first'; x.portal.showDates = false; x.portal.showAmounts = true; });
    const [open] = await rows();
    expect(open).toMatchObject({ guest: 'Somchai', date: null, holdUntil: null, guestAmount: 300_000 });
    expect(JSON.stringify(open)).not.toContain('Jaidee');
    expect((await anna.as.query(api.marketing.portal.terms, {})).guestName).toBe('first');
  });

  it('labels every stage for partners and filters waiting, payable and paid', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const stages: Stage[] = ['tracked', 'review', 'on_hold', 'payable', 'paid', 'void', 'tracked_only'];
    for (const [index, stage] of stages.entries()) await s.credit(anna.id, await s.book(`Guest ${index}`), { stage, createdAt: NOW - index * 1000, expected: 1_000 * (index + 1) });
    const page = (filter: 'all' | 'waiting' | 'payable' | 'paid') =>
      anna.as.query(api.marketing.portal.customers, { filter, paginationOpts: { numItems: 25, cursor: null } }).then(result => result.page);

    const all = await page('all');
    expect(all.map(row => row.stage)).toEqual(['booked', 'checking', 'on_hold', 'payable', 'paid', 'reversed', 'none']);
    expect(all.find(row => row.stage === 'reversed')!.commission).toBe(0);
    expect((await page('waiting')).map(row => row.stage)).toEqual(['booked', 'checking', 'on_hold']);
    expect((await page('payable')).map(row => row.stage)).toEqual(['payable']);
    expect((await page('paid')).map(row => row.stage)).toEqual(['paid']);
  });

  it('sums the chart by day and category, skipping reversed referrals', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const at = (date: string) => Date.parse(`${date}T05:00:00Z`);
    await s.credit(anna.id, await s.book('A'), { stage: 'tracked', createdAt: at('2026-12-15'), parts: [{ category: 'stays', amount: 50_000 }, { category: 'spa', amount: 20_000 }] });
    await s.credit(anna.id, await s.book('B'), { stage: 'payable', createdAt: at('2026-12-10'), parts: [{ category: 'dining', amount: 10_000 }] });
    await s.credit(anna.id, await s.book('C'), { stage: 'paid', createdAt: at('2026-12-05'), parts: [{ category: 'stays', amount: 30_000 }] });
    await s.credit(anna.id, await s.book('D'), { stage: 'void', createdAt: at('2026-12-14'), parts: [{ category: 'stays', amount: 99_000 }] });
    await s.credit(anna.id, await s.book('E'), { stage: 'paid', createdAt: at('2026-11-20'), parts: [{ category: 'stays', amount: 77_000 }] });

    const week = await anna.as.query(api.marketing.portal.series, { days: 7 });
    expect(week.points).toHaveLength(14);
    expect(week.points[0]!.date).toBe('2026-12-02');
    expect(week.points[week.points.length - 1]!.date).toBe('2026-12-15');
    const on = (date: string, category: Category) => week.points.find(point => point.date === date)!.parts[week.categories.indexOf(category)];
    expect(on('2026-12-15', 'stays')).toBe(50_000);
    expect(on('2026-12-15', 'spa')).toBe(20_000);
    expect(on('2026-12-10', 'dining')).toBe(10_000);
    expect(on('2026-12-05', 'stays')).toBe(30_000);
    expect(on('2026-12-14', 'stays')).toBe(0);
    const total = week.points.flatMap(point => point.parts).reduce((sum, value) => sum + value, 0);
    expect(total).toBe(110_000);
    // This week only (9–15 December): two referrals.
    expect(week).toMatchObject({ bookings: 2, earned: 80_000, partial: false });

    const { path } = await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa' });
    await s.t.run(async ctx => {
      const links = await ctx.db.query('marketingLinks').collect();
      for (const link of links) await ctx.db.patch(link._id, { opens: link.slug === path.slice(1) ? 5 : link.slug === 'r/anna' ? 3 : 100 });
    });
    expect((await anna.as.query(api.marketing.portal.series, { days: 7 })).clicks).toBe(8);
  });
});

describe('partner money and privacy', () => {
  it('counts payable only for approved referrals; one reopened after payable shows as resort checking; paid this year from statements', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const lastYear = Date.parse('2025-12-20T05:00:00Z');
    const approved = await s.credit(anna.id, await s.book('A'), { stage: 'payable', expected: 8_000, releaseAt: NOW - 2 * DAY });
    const reopened = await s.credit(anna.id, await s.book('B'), { stage: 'review', expected: 5_000, releaseAt: NOW - 3 * DAY });
    const milestone = await s.credit(anna.id, await s.book('C'), { stage: 'payable', expected: 6_000, createdAt: lastYear, releaseAt: lastYear + DAY });
    const reversed = await s.credit(anna.id, await s.book('D'), { stage: 'void', expected: 3_000 });
    await s.credit(anna.id, await s.book('E'), { stage: 'paid', expected: 7_000, releaseAt: NOW - 20 * DAY });
    const statement = (affiliateId: Id<'marketingAffiliates'>, periodTo: string, net: number, fields: Partial<Doc<'affiliateStatements'>> = {}) =>
      s.t.run(ctx => ctx.db.insert('affiliateStatements', {
        affiliateId, periodFrom: `${periodTo.slice(0, 8)}01`, periodTo, status: 'paid', createdAt: NOW - 10 * DAY, revision: 1,
        commission: net, reversals: 0, carriedIn: 0, gross: net, net, checks: [], checkedAt: NOW - 10 * DAY, programVersion: 1,
        minPayout: 0, carryOver: true, payBy: periodTo, lineCount: 1, ...fields,
      }));
    const statementId = await statement(anna.id, '2026-11-30', 3_000, { paidAt: NOW - 10 * DAY, paidOn: '2026-12-05' });
    // Paid this year for last December's period: counts. Paid last year, still to pay, carried or another partner's: not.
    await statement(anna.id, '2025-12-31', 4_000, { paidOn: '2026-01-06' });
    await statement(anna.id, '2025-11-30', 50_000, { paidOn: '2025-12-05' });
    await statement(anna.id, '2026-12-14', 9_000, { status: 'closed' });
    await statement(anna.id, '2026-10-31', 0, { status: 'carried', gross: 20_000, carriedTo: '2026-11-30' });
    await statement((await s.partner('ben')).id, '2026-11-30', 100_000, { paidOn: '2026-12-05' });
    await s.line(approved, anna.id, 'earn', 8_000);
    await s.line(reopened, anna.id, 'earn', 5_000);
    // Lines are summed by kind: a negative milestone line lowers its referral's money.
    await s.line(milestone, anna.id, 'earn', 6_000);
    await s.line(milestone, anna.id, 'milestone', -1_000);
    // Paid out last month, then reversed: the open reversal comes off the next payout.
    await s.line(reversed, anna.id, 'earn', 3_000, statementId);
    await s.line(reversed, anna.id, 'reversal', -3_000);

    const { stages } = await anna.as.query(api.marketing.portal.home, {});
    expect(stages).toMatchObject({ payable: 8_000 + 5_000 - 3_000, checking: 5_000 });
    // Transfers dated this resort year, net of tax withheld.
    expect(stages.paidThisYear).toBe(3_000 + 4_000);
  });

  it('with dates hidden, leaks no date or referral id through Home or the chart', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const at = (iso: string) => Date.parse(iso);
    // Booked earlier this month, approved last month, booked an hour ago.
    const early = await s.credit(anna.id, await s.book('Early'), { stage: 'tracked', createdAt: at('2026-12-02T05:00:00Z'), expected: 1_000 });
    const old = await s.credit(anna.id, await s.book('Old'), { stage: 'payable', createdAt: at('2026-10-20T05:00:00Z'), releaseAt: at('2026-11-20T05:00:00Z'), expected: 2_000 });
    const fresh = await s.credit(anna.id, await s.book('Fresh'), { stage: 'tracked', createdAt: NOW - 3_600_000, expected: 3_000, parts: [{ category: 'spa', amount: 3_000 }] });
    const since = NOW - 2 * DAY;
    const amounts = (home: { recent: { amount: number }[] }) => home.recent.map(event => event.amount);

    // Dates shown: exactly the events after the last visit, with their time.
    const dated = await anna.as.query(api.marketing.portal.home, { since });
    expect(dated.recent).toEqual([expect.objectContaining({ kind: 'booked', amount: 3_000, at: NOW - 3_600_000 })]);
    expect(amounts(await anna.as.query(api.marketing.portal.home, {}))).toEqual([3_000, 1_000, 2_000]);

    await s.saveSettings(x => { x.portal.showDates = false; });
    const home = await anna.as.query(api.marketing.portal.home, { since });
    // The last visit counts from the start of its month, so moving it can't find an event's day.
    expect(amounts(home)).toEqual([3_000, 1_000]);
    expect(amounts(await anna.as.query(api.marketing.portal.home, { since: at('2026-12-31T16:00:00Z') }))).toEqual([3_000, 1_000]);
    expect(home.recent.every(event => event.at === null)).toBe(true);
    const customerIds = (await s.customerPage(anna.as, 25, null)).page.map(row => row.id);
    expect(customerIds).toHaveLength(3);
    for (const event of home.recent) expect(customerIds).not.toContain(event.id);

    const month = await anna.as.query(api.marketing.portal.series, { days: 30 });
    expect(month).toMatchObject({ dated: false, points: [], categories: ['stays', 'spa'], totals: [1_000, 3_000], bookings: 2, earned: 4_000 });
    for (const text of [JSON.stringify(home), JSON.stringify(month), JSON.stringify(customerIds)]) {
      expect(text).not.toMatch(/20\d\d-\d\d/);
      for (const id of [early, old, fresh]) expect(text).not.toContain(id);
    }
  });

  it('counts a referral booked at resort midnight on that day, and one a moment earlier on the day before', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    // Resort midnight of 9 December, the first day of this week, is 17:00 UTC on 8 December.
    const midnight = Date.parse('2026-12-08T17:00:00Z');
    await s.credit(anna.id, await s.book('A'), { stage: 'tracked', createdAt: midnight, expected: 4_000 });
    await s.credit(anna.id, await s.book('B'), { stage: 'tracked', createdAt: midnight - 1, expected: 2_000 });
    const week = await anna.as.query(api.marketing.portal.series, { days: 7 });
    const on = (date: string) => week.points.find(point => point.date === date)!.parts[week.categories.indexOf('stays')];
    expect([on('2026-12-08'), on('2026-12-09')]).toEqual([2_000, 4_000]);
    expect(week).toMatchObject({ dated: true, bookings: 1, earned: 4_000, totals: [4_000] });
    // Today starts at 17:00 UTC yesterday too: a referral then is today's.
    await s.credit(anna.id, await s.book('C'), { stage: 'tracked', createdAt: Date.parse('2026-12-14T17:00:00Z'), expected: 1_000 });
    const { points } = await anna.as.query(api.marketing.portal.series, { days: 7 });
    expect(points[points.length - 1]).toEqual({ date: '2026-12-15', parts: [1_000] });
  });

  it('keeps partners apart across every page of customers', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const ben = await s.partner('ben');
    for (let index = 0; index < 7; index++) {
      await s.credit(anna.id, await s.book(`Anna ${index}`), { stage: 'tracked', createdAt: NOW - index * 2_000, expected: 100 + index });
      await s.credit(ben.id, await s.book(`Ben ${index}`), { stage: 'tracked', createdAt: NOW - index * 2_000 - 1_000, expected: 900 + index });
      // Anna's sale whose commission goes to the inviting guest.
      if (index % 3 === 0) await s.credit(anna.id, await s.book(`Invited ${index}`), { stage: 'tracked', createdAt: NOW - index * 2_000 - 500, expected: 500, payee: 'guest' });
    }
    const all = async (as: typeof anna.as) => {
      const seen: number[] = [];
      let cursor: string | null = null;
      for (let pages = 0; pages < 10; pages++) {
        const result = await s.customerPage(as, 3, cursor);
        seen.push(...result.page.map(row => row.commission));
        if (result.isDone) return seen;
        cursor = result.continueCursor;
      }
      throw new Error('too many pages');
    };
    expect(await all(anna.as)).toEqual([100, 101, 102, 103, 104, 105, 106]);
    expect(await all(ben.as)).toEqual([900, 901, 902, 903, 904, 905, 906]);
  });
});

describe('partner links', () => {
  it('makes one link per destination and language, idempotently, only where the resort allows', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const count = () => s.t.run(async ctx => (await ctx.db.query('marketingLinks').collect()).length);
    const before = await count();

    // The canonical link already is the booking link with no page language.
    expect(await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'stays' })).toEqual({ destination: 'stays', language: null, path: '/r/anna', opens: 0, active: true });
    const spaTh = await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa', language: 'th' });
    expect(spaTh).toEqual({ destination: 'spa', language: 'th', path: '/r/anna-spa-th', opens: 0, active: true });
    expect(await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa', language: 'th' })).toEqual(spaTh);
    expect(await count()).toBe(before + 1);
    expect((await anna.as.query(api.marketing.portal.links, {})).links).toEqual(expect.arrayContaining([spaTh, expect.objectContaining({ path: '/r/anna' })]));

    // The spa menu resolves to /services, in the link's language.
    const resolved = await s.t.query(api.marketing.public.resolveLink, { slug: 'r/anna-spa-th' });
    expect(resolved?.path).toMatch(/^\/th\/services\?mk=r%2Fanna-spa-th/);

    await s.saveSettings(x => { x.portal.destinations = ['stays', 'spa']; x.portal.languages = ['en', 'th']; });
    expect(await reasonOf(anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'dining' }))).toBe('refused');
    expect(await reasonOf(anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa', language: 'zh' }))).toBe('refused');
    // Home is always allowed.
    expect((await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'home', language: 'en' })).path).toBe('/r/anna-home-en');
    expect((await anna.as.query(api.marketing.portal.links, {})).destinations).toEqual(['stays', 'spa', 'home']);

    // Another partner's links never show.
    const ben = await s.partner('ben');
    expect((await ben.as.query(api.marketing.portal.links, {})).links.map(link => link.path)).toEqual(['/r/ben']);
  });

  it('takes the next slug when one is taken, and never lists draft or archived links', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const ben = await s.partner('ben');
    const insert = (slug: string, status: 'draft' | 'archived', affiliateId: Id<'marketingAffiliates'>, destination: { kind: 'services' } | { kind: 'experiences' }) =>
      s.t.run(ctx => ctx.db.insert('marketingLinks', {
        affiliateId, slug, name: slug, campaignId: s.campaignId, destination, entry: 'link', status, opens: 7,
        createdAt: NOW, updatedAt: NOW, updatedByEmail: 'owner@example.com',
      }));
    // Another partner's link holds the slug Anna's would take; Anna's own draft and archived links for dining.
    await insert('r/anna-spa-th', 'archived', ben.id, { kind: 'services' });
    await insert('r/anna-dining', 'draft', anna.id, { kind: 'experiences' });
    await insert('r/anna-dining-2', 'archived', anna.id, { kind: 'experiences' });
    expect((await anna.as.query(api.marketing.portal.links, {})).links.map(link => link.path)).toEqual(['/r/anna']);

    expect((await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa', language: 'th' })).path).toBe('/r/anna-spa-th-2');
    expect(await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'dining' })).toEqual({
      destination: 'dining', language: null, path: '/r/anna-dining-3', opens: 0, active: true,
    });
    expect((await anna.as.query(api.marketing.portal.links, {})).links.map(link => link.path).sort())
      .toEqual(['/r/anna', '/r/anna-dining-3', '/r/anna-spa-th-2']);
  });

  it('opens a paused portal link again while the partner is active', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const { path } = await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'dining' });
    await s.t.run(async ctx => {
      const link = (await ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', path.slice(1))).unique())!;
      await ctx.db.patch(link._id, { status: 'paused' });
    });
    expect((await anna.as.query(api.marketing.portal.links, {})).links.find(link => link.path === path)?.active).toBe(false);
    expect((await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'dining' })).active).toBe(true);
  });
});

describe('partner pause', () => {
  it('opens the partner’s portal links again when the partner is paused and resumed', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const setStatus = (status: 'active' | 'paused') =>
      s.owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId: anna.id, status });
    const spa = await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa', language: 'th' });
    const view = async () => new Map((await anna.as.query(api.marketing.portal.links, {})).links.map(link => [link.path, link]));

    await setStatus('paused');
    expect([...(await view()).values()].map(link => link.active)).toEqual([false, false]);
    // While paused, the builder's link stays paused, and one made now starts paused.
    expect((await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa', language: 'th' })).active).toBe(false);
    const dining = await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'dining', language: 'en' });
    expect(dining.active).toBe(false);
    await s.t.mutation(api.marketing.public.recordOpen, { slug: spa.path.slice(1), bot: false });
    expect((await view()).get(spa.path)?.opens).toBe(0);

    await setStatus('active');
    const links = await view();
    expect([...links.keys()].sort()).toEqual(['/r/anna', '/r/anna-dining-en', '/r/anna-spa-th']);
    expect([...links.values()].every(link => link.active)).toBe(true);
    expect(await anna.as.mutation(api.marketing.portal.ensureLink, { destination: 'spa', language: 'th' })).toEqual({ ...spa, active: true });
    await s.t.mutation(api.marketing.public.recordOpen, { slug: spa.path.slice(1), bot: false });
    expect((await view()).get(spa.path)?.opens).toBe(1);
  });

  it('leaves drafts and archived aliases alone and other aliases paused', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const insert = (slug: string, status: 'draft' | 'active' | 'archived') => s.t.run(ctx => ctx.db.insert('marketingLinks', {
      affiliateId: anna.id, slug, name: slug, campaignId: s.campaignId, destination: { kind: 'home' }, entry: 'link', status, opens: 0,
      createdAt: NOW, updatedAt: NOW, updatedByEmail: 'owner@example.com',
    }));
    const ids = { draft: await insert('anna-draft', 'draft'), alias: await insert('anna-post', 'active'), old: await insert('anna-old', 'archived') };
    for (const status of ['paused', 'active'] as const)
      await s.owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId: anna.id, status });
    const status = await s.t.run(async ctx => Promise.all(Object.values(ids).map(async id => (await ctx.db.get(id))!.status)));
    // The owner turns a plain alias back on deliberately, in the Links tab.
    expect(status).toEqual(['draft', 'paused', 'archived']);
  });
});

describe('guest names', () => {
  it.each([
    ['Mr Somchai Jaidee', 'S***', 'Somchai'],
    // Family name first, or "Surname, Given": masked in both modes, never a surname as the first name.
    ['王小明', '王***', '王***'],
    ['Jaidee, Somchai', 'J***', 'J***'],
    ['佐藤 花子', '佐***', '佐***'],
    ['김민준', '김***', '김***'],
    // A romanised name reads in the order it was typed.
    ['Wang Xiaoming', 'W***', 'Wang'],
    // Thai: the consonant after a leading vowel, and titles typed onto the name come off.
    ['เอกชัย', 'อ***', 'เอกชัย'],
    ['นายสมชาย ใจดี', 'ส***', 'สมชาย'],
    ['นางสาวสมหญิง ใจดี', 'ส***', 'สมหญิง'],
    ['น.ส.ไพลิน ใจดี', 'พ***', 'ไพลิน'],
    ['ด.ช.เอก ใจดี', 'อ***', 'เอก'],
    ['นาย สมชาย ใจดี', 'ส***', 'สมชาย'],
    // A name that only starts like a title keeps its letters.
    ['คุณากร ศรีสุข', 'ค***', 'คุณากร'],
    ['   ', null, null],
  ])('%s → %s (masked), %s (first name)', (name, masked, first) => {
    expect(maskGuestName(name, 'masked')).toBe(masked);
    expect(maskGuestName(name, 'first')).toBe(first);
  });
});

describe('media kit', () => {
  it('shows partners the kit only while the resort shares it', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const propertyId = await s.property(['https://cdn.example/pool.jpg', 'https://cdn.example/spa.jpg']);
    const id = await s.owner.mutation(api.marketing.partnerKit.add, { propertyId, url: 'https://cdn.example/pool.jpg', alt: 'Pool at dusk', caption: { th: 'สระว่ายน้ำ' } });
    expect(await anna.as.query(api.marketing.portal.mediaKit, {})).toEqual({
      enabled: true, items: [{ id, url: 'https://cdn.example/pool.jpg', alt: 'Pool at dusk', caption: { th: 'สระว่ายน้ำ' } }],
    });
    expect((await anna.as.query(api.marketing.portal.home, {})).mediaKit).toBe(true);
    await s.saveSettings(x => { x.portal.mediaKit = false; });
    expect(await anna.as.query(api.marketing.portal.mediaKit, {})).toEqual({ enabled: false, items: [] });
    expect((await anna.as.query(api.marketing.portal.home, {})).mediaKit).toBe(false);
  });

  it('drops photos whose villa is offline or no longer shows them', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const one = await s.property(['https://cdn.example/pool.jpg', 'https://cdn.example/spa.jpg']);
    const two = await s.property(['https://cdn.example/beach.jpg']);
    const add = (propertyId: Id<'properties'>, url: string) => s.owner.mutation(api.marketing.partnerKit.add, { propertyId, url, alt: url, caption: {} });
    const pool = await add(one, 'https://cdn.example/pool.jpg');
    await add(one, 'https://cdn.example/spa.jpg');
    const beach = await add(two, 'https://cdn.example/beach.jpg');
    const shown = async () => (await anna.as.query(api.marketing.portal.mediaKit, {})).items.map(item => item.id);
    expect(await shown()).toHaveLength(3);

    await s.t.run(ctx => ctx.db.patch(one, { images: ['https://cdn.example/pool.jpg'] }));
    expect(await shown()).toEqual([pool, beach]);
    await s.t.run(ctx => ctx.db.patch(two, { status: 'draft' }));
    expect(await shown()).toEqual([pool]);
    await s.t.run(ctx => ctx.db.delete(one));
    expect(await shown()).toEqual([]);
  });

  it('neither offers nor shows a retired demo picture', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const one = await s.property(['/garden-image.webp', 'https://cdn.example/pool.jpg']);
    await s.property(['/garden-image.webp']);
    expect((await s.owner.query(api.marketing.partnerKit.list, {})).photos).toMatchObject([{ propertyId: one, urls: ['https://cdn.example/pool.jpg'] }]);
    const add = (url: string) => s.owner.mutation(api.marketing.partnerKit.add, { propertyId: one, url, alt: 'Garden', caption: {} });
    await expect(add('/garden-image.webp')).rejects.toThrow('published photos');
    // Put in the kit before it was retired.
    await s.t.run(async ctx => { await ctx.db.insert('partnerKitItems', { url: '/garden-image.webp', propertyId: one, alt: 'Garden', caption: {}, order: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }); });
    expect((await anna.as.query(api.marketing.portal.mediaKit, {})).items).toEqual([]);
  });

  it('lets only partner managers curate it, from the villas’ own photos', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const propertyId = await s.property(['https://cdn.example/pool.jpg', 'https://cdn.example/spa.jpg']);
    await s.t.run(ctx => ctx.db.insert('marketingGrants', { email: 'viewer@example.com', role: 'viewer', tokenIdentifier: 'viewer', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const viewer = s.t.withIdentity({ email: 'viewer@example.com', emailVerified: true, tokenIdentifier: 'viewer' });
    const add = { propertyId, url: 'https://cdn.example/pool.jpg', alt: 'Pool', caption: {} };

    expect(await reasonOf(viewer.mutation(api.marketing.partnerKit.add, add))).not.toBe('ok');
    expect(await reasonOf(anna.as.mutation(api.marketing.partnerKit.add, add))).not.toBe('ok');
    expect(await reasonOf(s.owner.mutation(api.marketing.partnerKit.add, { ...add, url: 'https://elsewhere.example/x.jpg' }))).toBe('NOT_FOUND');
    const pool = await s.owner.mutation(api.marketing.partnerKit.add, add);
    expect(await reasonOf(s.owner.mutation(api.marketing.partnerKit.add, add))).toBe('KIT_DUPLICATE');
    const spa = await s.owner.mutation(api.marketing.partnerKit.add, { ...add, url: 'https://cdn.example/spa.jpg', alt: 'Spa' });
    // A viewer may look, not change.
    expect((await viewer.query(api.marketing.partnerKit.list, {})).items.map(item => item.id)).toEqual([pool, spa]);
    expect(await reasonOf(viewer.mutation(api.marketing.partnerKit.reorder, { ids: [spa, pool] }))).not.toBe('ok');
    expect(await reasonOf(s.owner.mutation(api.marketing.partnerKit.reorder, { ids: [spa] }))).toBe('KIT_CHANGED');
    await s.owner.mutation(api.marketing.partnerKit.reorder, { ids: [spa, pool] });
    await s.owner.mutation(api.marketing.partnerKit.update, { id: pool, alt: 'Pool at dusk', caption: { en: 'Swim at sunset' } });
    expect((await anna.as.query(api.marketing.portal.mediaKit, {})).items.map(item => [item.alt, item.caption.en ?? null]))
      .toEqual([['Spa', null], ['Pool at dusk', 'Swim at sunset']]);
    await s.owner.mutation(api.marketing.partnerKit.remove, { id: spa });
    expect((await anna.as.query(api.marketing.portal.mediaKit, {})).items.map(item => item.id)).toEqual([pool]);
  });
});

describe('partner terms', () => {
  it('shows the programme version in force with its rates and payout rules', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const first = await anna.as.query(api.marketing.portal.terms, {});
    expect(first).toMatchObject({ version: 0, guestName: 'masked', accepted: { version: null, at: null } });
    await anna.as.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: 0 });
    await s.saveSettings(x => { x.payouts.holdDays = 21; });
    expect(await anna.as.query(api.marketing.portal.terms, {})).toMatchObject({ version: 1, holdDays: 21, changed: true, accepted: { version: 0, at: NOW } });
    // Only the version in force can be accepted.
    expect(await reasonOf(anna.as.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: 0 }))).toBe('refused');
    await anna.as.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: 1 });
    expect((await anna.as.query(api.marketing.portal.terms, {})).accepted.version).toBe(1);
  });

  it('asks again only when the terms change, not on every programme save', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    const state = async () => {
      const [terms, home] = await Promise.all([anna.as.query(api.marketing.portal.terms, {}), anna.as.query(api.marketing.portal.home, {})]);
      return { version: terms.version, changed: terms.changed, newTerms: home.newTerms };
    };
    expect(await state()).toEqual({ version: 0, changed: true, newTerms: true });
    await anna.as.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: 0 });
    expect(await state()).toEqual({ version: 0, changed: false, newTerms: false });

    // A share message and another partner type's rate aren't Anna's terms.
    await s.saveSettings(x => { x.invites.message.en = 'Come and stay with us'; });
    await s.saveSettings(x => { x.partners.types[0]!.rates.stays = { kind: 'percent', bps: 1500 }; });
    expect(await state()).toEqual({ version: 2, changed: false, newTerms: false });

    // Her own rate is.
    await s.saveSettings(x => { x.partners.overrides.push({ affiliateId: anna.id, category: 'stays', rate: { kind: 'percent', bps: 700 } }); });
    expect(await state()).toEqual({ version: 3, changed: true, newTerms: true });
    await anna.as.mutation(api.marketing.partnerProfiles.acceptTerms, { termsVersion: 3 });
    expect(await state()).toEqual({ version: 3, changed: false, newTerms: false });

    // So is what the portal shows her.
    await s.saveSettings(x => { x.portal.showAmounts = true; });
    expect((await state()).changed).toBe(true);
  });

  it('says whether the programme pays commission yet', async () => {
    const s = await setup();
    const anna = await s.partner('anna');
    expect((await anna.as.query(api.marketing.portal.terms, {})).programme).toBe(true);
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
    expect((await anna.as.query(api.marketing.portal.terms, {})).programme).toBe(false);
  });
});
