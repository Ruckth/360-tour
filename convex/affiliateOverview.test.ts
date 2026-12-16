// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import type { Stage } from './shared/referralLedger';
import { PROGRAMME_DEFAULTS } from './shared/referralProgram';
import { resortMidnight } from './shared/time';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
/** 20 January 2027, resort time: "this month" is January, "last month" December 2026. */
const NOW = resortMidnight('2027-01-20') + 10 * 3_600_000;
const JAN = resortMidnight('2027-01-05');
const DEC = resortMidnight('2026-12-10');
let clock = NOW;

beforeEach(() => {
  clock = NOW;
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function setup() {
  // Partners and guests exist before the first sale: creation times only move forward in convex-test.
  clock = resortMidnight('2026-11-01');
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  const campaignId = await admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  const partner = (slug: string, partnerType?: string, id?: Id<'marketingAffiliates'>) =>
    admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { id, name: slug, slug, campaignId, ...(partnerType ? { partnerType } : {}) });
  const guest = () => t.run(ctx => ctx.db.insert('customers', { name: 'Mali Srisuk', email: 'mali@example.com', createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 }));
  let seq = 0;
  /** A programme credit captured at `at` (the clock moves there, so `_creationTime` does too). */
  const credit = async (at: number, fields: Partial<Doc<'affiliateCredits'>> & { stage: Stage; payee?: Doc<'affiliateCredits'>['payee'] }) => {
    clock = at;
    seq += 1;
    const id = await t.run(ctx => ctx.db.insert('affiliateCredits', {
      sourceKey: `booking:${seq}`, snapshot: { capturedAt: at, candidates: [], flags: [] },
      state: 'approved', eligibleNet: 0, approvedNet: 0, eligible: true, revision: 1, createdAt: at, updatedAt: at, programVersion: 0,
      ...fields,
    }));
    clock = NOW;
    return id;
  };
  /**
   * A ledger line on a credit (`statementId`: already on a partner statement), written at the credit's
   * time so the credits that follow keep theirs.
   */
  const line = async (creditId: Id<'affiliateCredits'>, payee: NonNullable<Doc<'affiliateCredits'>['payee']>, kind: Doc<'referralLedger'>['kind'], amount: number, extra: Partial<Doc<'referralLedger'>> = {}) => {
    clock = (await t.run(ctx => ctx.db.get(creditId)))!.createdAt;
    await t.run(ctx => ctx.db.insert('referralLedger', {
      creditId, payeeKind: payee.kind, ...(payee.kind === 'partner' ? { affiliateId: payee.affiliateId } : { customerId: payee.customerId }),
      kind, amount, programVersion: 0, createdAt: clock, actor: 'system:affiliate', ...extra,
    }));
    clock = NOW;
  };
  const overview = (month: string) => admin.query(api.marketing.affiliateOverview.overview, { month });
  return { t, admin, partner, guest, credit, line, overview };
}

const asPartner = (affiliateId: Id<'marketingAffiliates'>) => ({ kind: 'partner' as const, affiliateId });

it('sums partner and invite sales per resort month, what is owed now and the guest credit released', async () => {
  const s = await setup();
  const anna = await s.partner('anna', 'creator');
  const ben = await s.partner('ben', 'driver');
  const mali = await s.guest();
  // Inserted in time order (creation time only moves forward). December: a sale now payable (owed) and a guest reward released in January.
  const benPayable = await s.credit(DEC, { stage: 'payable', payee: asPartner(ben), eligibleNet: 300_000, expected: 30_000, releaseAt: DEC + 86_400_000 });
  await s.line(benPayable, asPartner(ben), 'earn', 30_000);
  const maliPayable = await s.credit(DEC + 1000, { stage: 'payable', payee: { kind: 'guest', customerId: mali }, eligibleNet: 80_000, expected: 50_000, releaseAt: JAN + 9000 });
  await s.line(maliPayable, { kind: 'guest', customerId: mali }, 'earn', 50_000);
  await s.credit(JAN, { stage: 'on_hold', payee: asPartner(anna), eligibleNet: 200_000, expected: 16_000, releaseAt: NOW + 86_400_000 });
  await s.credit(JAN + 1000, { stage: 'tracked', payee: asPartner(anna), eligibleNet: 100_000, expected: 8_000, prepicked: true });
  await s.credit(JAN + 2000, { stage: 'review', payee: asPartner(ben), state: 'pending', eligibleNet: 50_000, expected: 5_000 });
  // Cancelled or refused sales don't count as sales; unpaid sales count with nothing collected.
  await s.credit(JAN + 3000, { stage: 'void', payee: asPartner(ben), eligibleNet: 90_000 });
  await s.credit(JAN + 4000, { stage: 'tracked', payee: asPartner(ben), eligible: false, eligibleNet: 0 });
  await s.credit(JAN + 5000, { stage: 'tracked', payee: { kind: 'guest', customerId: mali }, eligibleNet: 120_000, expected: 50_000 });

  const january = await s.overview('2027-01');
  if (!january.enabled) throw new Error('Programme is on');
  expect(january).toMatchObject({
    month: '2027-01', partnerSales: 350_000, partnerBookings: 4, inviteSales: 120_000, inviteBookings: 1,
    owed: 46_000, guestCredit: 50_000, guestReleased: 1, needsDecision: { review: 1, prepicked: 1 }, partners: 2, partial: false,
  });
  expect(january.top.map(row => [row.name, row.sales, row.bookings, row.owed, row.partnerType])).toEqual([
    ['anna', 300_000, 2, 16_000, 'creator'],
    ['ben', 50_000, 2, 30_000, 'driver'],
  ]);

  const december = await s.overview('2026-12');
  if (!december.enabled) throw new Error('Programme is on');
  expect(december).toMatchObject({ month: '2026-12', partnerSales: 300_000, partnerBookings: 1, inviteSales: 80_000, guestCredit: 0, owed: 46_000 });
});

it('marks a partner with an own rate, and lists at most 20 top partners as partial', async () => {
  const s = await setup();
  const ids: Id<'marketingAffiliates'>[] = [];
  for (let i = 0; i < 21; i++) ids.push(await s.partner(`p${i}`));
  for (const [i, affiliateId] of ids.entries()) await s.credit(JAN + i, { stage: 'tracked', payee: asPartner(affiliateId), eligibleNet: 1000 * (i + 1) });
  await s.t.run(ctx => ctx.db.insert('affiliateProgramVersions', {
    version: 1, effectiveAt: JAN - 1, effectiveFrom: '2027-01-04', status: 'active', reason: 'Own rate', money: true, savedAt: JAN - 1, savedByEmail: 'owner@example.com',
    changes: [], settings: { ...PROGRAMME_DEFAULTS, partners: { ...PROGRAMME_DEFAULTS.partners, overrides: [{ affiliateId: ids[20]!, category: 'stays', rate: { kind: 'percent', bps: 1000 } }] } },
  }));
  const result = await s.overview('2027-01');
  if (!result.enabled) throw new Error('Programme is on');
  expect(result.top).toHaveLength(20);
  expect(result.partial).toBe(true);
  expect(result.top[0]).toMatchObject({ name: 'p20', ownRate: true });
  expect(result.top[1]).toMatchObject({ name: 'p19', ownRate: false });
});

it('gives a viewer the same numbers and no guest names, and nothing while the switch is off', async () => {
  const s = await setup();
  const anna = await s.partner('anna');
  const mali = await s.guest();
  await s.credit(JAN, { stage: 'on_hold', payee: asPartner(anna), eligibleNet: 200_000, expected: 16_000 });
  await s.credit(JAN + 1, { stage: 'tracked', payee: { kind: 'guest', customerId: mali }, eligibleNet: 120_000, expected: 50_000 });
  await s.admin.mutation(api.marketing.access.setGrant, { expectedGrant: null, email: 'viewer@example.com', role: 'viewer' });
  const viewer = s.t.withIdentity({ emailVerified: true, email: 'viewer@example.com', tokenIdentifier: 'viewer' });
  await viewer.mutation(api.marketing.access.claimInvite, {});
  const owner = await s.overview('2027-01');
  const seen = await viewer.query(api.marketing.affiliateOverview.overview, { month: '2027-01' });
  expect(seen).toEqual(owner);
  expect(JSON.stringify(seen)).not.toMatch(/Mali|mali@|Srisuk/);

  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
  expect(await viewer.query(api.marketing.affiliateOverview.overview, { month: '2027-01' })).toEqual({ enabled: false });
});

it("lets a partner take one of the programme's own types while the programme is on", async () => {
  const s = await setup();
  const boats = { id: 'boat', name: 'Boat operators', note: '', rates: { stays: { kind: 'off' as const }, spa: { kind: 'percent' as const, bps: 1000 }, dining: { kind: 'off' as const } } };
  await s.t.run(ctx => ctx.db.insert('affiliateProgramVersions', {
    version: 1, effectiveAt: 0, effectiveFrom: '2026-10-01', status: 'active', reason: 'Boats', money: true, savedAt: 0, savedByEmail: 'owner@example.com',
    changes: [], settings: { ...PROGRAMME_DEFAULTS, partners: { ...PROGRAMME_DEFAULTS.partners, types: [PROGRAMME_DEFAULTS.partners.types[0]!, boats] } },
  }));
  await expect(s.partner('captain', 'boat')).resolves.toBeTruthy();
  await expect(s.partner('desk', 'desk')).rejects.toThrow('Choose a partner type: Drivers and taxis, Boat operators');
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
  await expect(s.partner('captain2', 'boat')).rejects.toThrow('driver, tour desk, creator or agency');
  const desk = await s.partner('desk2', 'desk');
  // Back on: a partner keeps a type the programme no longer lists until someone picks another.
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
  await expect(s.partner('desk2', 'desk', desk)).resolves.toBe(desk);
  await expect(s.partner('desk2', 'creator', desk)).rejects.toThrow('Choose a partner type');

  // Switched off: the partner on a programme-only type still saves with it, and can move to a fixed type.
  const captain = (await s.t.run(ctx => ctx.db.query('marketingAffiliates').withIndex('by_slug', q => q.eq('slug', 'captain')).unique()))!._id;
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
  await expect(s.partner('captain', 'boat', captain)).resolves.toBe(captain);
  await expect(s.partner('captain', 'unknown', captain)).rejects.toThrow('driver, tour desk, creator or agency');
  await expect(s.partner('captain', 'creator', captain)).resolves.toBe(captain);
});

it('sums guest credit from every ledger line, milestone bonuses and their reversals included', async () => {
  const s = await setup();
  const mali = await s.guest();
  const anna = await s.partner('anna', 'creator');
  const guest = { kind: 'guest' as const, customerId: mali };
  const first = await s.credit(DEC, { stage: 'payable', payee: guest, eligibleNet: 120_000, expected: 50_000, releaseAt: JAN + 1000 });
  const third = await s.credit(DEC + 1, { stage: 'paid', payee: guest, eligibleNet: 120_000, expected: 50_000, releaseAt: JAN + 2000 });
  // Once a partner's: their lines on it don't count as guest credit.
  const moved = await s.credit(DEC + 2, { stage: 'payable', payee: guest, eligibleNet: 120_000, expected: 50_000, releaseAt: JAN + 3000 });
  await s.line(first, guest, 'earn', 50_000);
  await s.line(third, guest, 'earn', 50_000);
  await s.line(third, guest, 'milestone', 100_000, { note: 'milestone_3' });
  await s.line(moved, asPartner(anna), 'earn', 16_000);
  await s.line(moved, asPartner(anna), 'reversal', -16_000, { note: 'pick_changed' });
  await s.line(moved, guest, 'earn', 50_000);
  let january = await s.overview('2027-01');
  if (!january.enabled) throw new Error('Programme is on');
  expect(january).toMatchObject({ guestCredit: 250_000, guestReleased: 3 });
  // A refund takes the third friend back: their milestone is reversed with a negative milestone line.
  await s.line(third, guest, 'reversal', -50_000, { note: 'sale_closed' });
  await s.line(third, guest, 'milestone', -100_000, { note: 'milestone_3' });
  january = await s.overview('2027-01');
  if (!january.enabled) throw new Error('Programme is on');
  expect(january.guestCredit).toBe(100_000);
});

it('owes what partner lines hold until a statement takes them, plus on-hold commission still to be earned', async () => {
  const s = await setup();
  const anna = await s.partner('anna', 'creator');
  const statementId = await s.t.run(ctx => ctx.db.insert('affiliateStatements', {
    affiliateId: anna, periodFrom: '2026-11-01', periodTo: '2026-11-30', status: 'paid', createdAt: 1, revision: 0,
    commission: 10_000, reversals: 0, carriedIn: 0, gross: 10_000, net: 10_000, checks: [], checkedAt: 1, programVersion: 1,
    minPayout: 0, carryOver: true, payBy: '2026-12-05', lineCount: 1, paidAt: 1, paidOn: '2026-12-05',
  }));
  // Reopened after it earned: back in Review, its unpaid earn line still stands.
  const reopened = await s.credit(JAN, { stage: 'review', state: 'pending', payee: asPartner(anna), eligibleNet: 200_000, expected: 20_000 });
  await s.line(reopened, asPartner(anna), 'earn', 20_000);
  // Reopened, then approved again: the release only earns the difference.
  const again = await s.credit(JAN + 1, { stage: 'on_hold', payee: asPartner(anna), eligibleNet: 250_000, expected: 25_000 });
  await s.line(again, asPartner(anna), 'earn', 20_000);
  // Already paid on a statement once, then reopened and approved for a little more.
  const paidBefore = await s.credit(JAN + 2, { stage: 'on_hold', payee: asPartner(anna), eligibleNet: 120_000, expected: 12_000 });
  await s.line(paidBefore, asPartner(anna), 'earn', 10_000, { statementId });
  // A fresh hold: all of it.
  await s.credit(JAN + 3, { stage: 'on_hold', payee: asPartner(anna), eligibleNet: 80_000, expected: 8_000 });
  const january = await s.overview('2027-01');
  if (!january.enabled) throw new Error('Programme is on');
  expect(january.owed).toBe(20_000 + 25_000 + 2_000 + 8_000);
  expect(january.top).toMatchObject([{ name: 'anna', owed: 55_000 }]);
  // The partner's balances read the same: unpaid lines payable, on hold only what is still to be earned.
  const balances = await s.admin.query(api.marketing.referralLedger.partnerBalances, {});
  expect(balances.rows.find(row => row.affiliateId === anna)).toMatchObject({ payable: 20_000 + 20_000, onHold: 5_000 + 2_000 + 8_000 });
});

it("partner balances: on hold less what is held, closed-unpaid statements payable, paid this year by transfer date; the Overview's owed agrees", async () => {
  const s = await setup();
  const anna = await s.partner('anna', 'creator');
  const ben = await s.partner('ben', 'driver');
  const statement = (affiliateId: Id<'marketingAffiliates'>, periodFrom: string, periodTo: string, fields: Partial<Doc<'affiliateStatements'>> & Pick<Doc<'affiliateStatements'>, 'status' | 'gross'>) =>
    s.t.run(ctx => ctx.db.insert('affiliateStatements', {
      affiliateId, periodFrom, periodTo, createdAt: 1, revision: 0, commission: fields.gross, reversals: 0, carriedIn: 0, net: fields.gross,
      checks: [], checkedAt: 1, programVersion: 1, minPayout: 0, carryOver: true, payBy: periodTo, lineCount: 1, ...fields,
    }));
  // Paid on 31 December (last resort year), on 5 January and (net of withholding) on 19 January.
  await statement(anna, '2026-12-01', '2026-12-15', { status: 'paid', gross: 9_000, paidAt: 1, paidOn: '2026-12-31' });
  await statement(anna, '2026-12-16', '2026-12-31', { status: 'paid', gross: 7_000, paidAt: 1, paidOn: '2027-01-05' });
  await statement(anna, '2027-01-01', '2027-01-15', { status: 'paid', gross: 5_000, net: 4_500, paidAt: 1, paidOn: '2027-01-19' });
  // Closed, not paid yet: still owed. A carried balance waits for the next statement.
  const closed = await statement(anna, '2027-01-16', '2027-01-31', { status: 'closed', gross: 30_000 });
  await statement(ben, '2027-01-16', '2027-01-31', { status: 'closed', gross: 12_000 });
  await statement(ben, '2026-12-16', '2026-12-31', { status: 'carried', gross: 300, net: 0, carriedTo: '2027-01-31' });
  // Re-approved after it earned: the release only earns the difference.
  const again = await s.credit(JAN, { stage: 'on_hold', payee: asPartner(anna), eligibleNet: 250_000, expected: 25_000 });
  await s.line(again, asPartner(anna), 'earn', 20_000);
  const onStatement = await s.credit(JAN + 1, { stage: 'payable', payee: asPartner(anna), eligibleNet: 300_000, expected: 30_000 });
  await s.line(onStatement, asPartner(anna), 'earn', 30_000, { statementId: closed });
  await s.credit(JAN + 2, { stage: 'tracked', payee: asPartner(ben), eligibleNet: 10_000 });

  const balances = async () => {
    const result = await s.admin.query(api.marketing.referralLedger.partnerBalances, {});
    return Object.fromEntries(result.rows.map(row => [row.name, [row.onHold, row.payable, row.paidThisYear]]));
  };
  expect(await balances()).toEqual({ anna: [5_000, 20_000 + 30_000, 7_000 + 4_500], ben: [0, 12_000, 0] });
  const january = await s.overview('2027-01');
  if (!january.enabled) throw new Error('Programme is on');
  expect(january.owed).toBe(55_000 + 12_000);
  expect(january.top.map(row => [row.name, row.owed])).toEqual([['anna', 55_000], ['ben', 12_000]]);

  // Across New Year in resort time: on 31 December only that day's transfer is this year's.
  clock = resortMidnight('2027-01-01') - 1;
  expect((await balances()).anna?.[2]).toBe(9_000);
  clock = resortMidnight('2027-01-01');
  expect((await balances()).anna?.[2]).toBe(7_000 + 4_500);
});

it('counts pre-picked credits until they are paid, as the Review list does', async () => {
  const s = await setup();
  const anna = await s.partner('anna');
  for (const stage of ['tracked', 'on_hold', 'payable', 'paid', 'void'] as const) {
    await s.credit(JAN, { stage, payee: asPartner(anna), prepicked: true, eligibleNet: 10_000 });
  }
  await s.credit(JAN + 1, { stage: 'review', state: 'pending', payee: asPartner(anna), eligibleNet: 10_000 });
  const january = await s.overview('2027-01');
  if (!january.enabled) throw new Error('Programme is on');
  expect(january.needsDecision).toEqual({ review: 1, prepicked: 3 });
});

it('reads the month the client asks for, split at resort midnight, and refuses anything but YYYY-MM', async () => {
  const s = await setup();
  const anna = await s.partner('anna');
  const mali = await s.guest();
  const newYear = resortMidnight('2027-01-01');
  await s.credit(newYear - 1, { stage: 'tracked', payee: asPartner(anna), eligibleNet: 10_000 });
  const lastDecember = await s.credit(newYear - 1, { stage: 'payable', payee: { kind: 'guest', customerId: mali }, eligibleNet: 1, releaseAt: newYear - 1 });
  await s.line(lastDecember, { kind: 'guest', customerId: mali }, 'earn', 30_000);
  await s.credit(newYear, { stage: 'tracked', payee: asPartner(anna), eligibleNet: 20_000 });
  const firstJanuary = await s.credit(newYear, { stage: 'payable', payee: { kind: 'guest', customerId: mali }, eligibleNet: 1, releaseAt: newYear });
  await s.line(firstJanuary, { kind: 'guest', customerId: mali }, 'earn', 40_000);
  const december = await s.overview('2026-12');
  const january = await s.overview('2027-01');
  expect(december).toMatchObject({ month: '2026-12', partnerSales: 10_000, guestCredit: 30_000 });
  expect(january).toMatchObject({ month: '2027-01', partnerSales: 20_000, guestCredit: 40_000 });
  for (const month of ['2027-1', '2027-13', '2027-00', 'January', '2027-01-01'])
    await expect(s.overview(month)).rejects.toThrow('Choose a month as YYYY-MM');
});
