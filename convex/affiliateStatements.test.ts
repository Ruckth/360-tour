// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { syncAffiliateCredit } from './marketing/affiliateCredits';
import { settleTo } from './marketing/private/ledgerLines';
import { closedUnpaidByPartner } from './marketing/private/statementModel';
import {
  carriesAfterChange, certificateNumber, closeStatus, payByDate, periodContaining, periodEndingOn, statementChecks, statementTotals, withholdingFor,
  type CheckInput,
} from './shared/affiliateStatements';
import { PROGRAMME_DEFAULTS, type ProgrammeSettings } from './shared/referralProgram';
import { RESORT_BRANCH_KEY } from './shared/resortBranch';
import { resortDateTime } from './shared/time';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
/** A valid Thai ID (check digit 8) and a valid company tax ID (check digit 1). */
const THAI_ID = '1102012345678';
const COMPANY_ID = '0105536000011';
/** The resort's own tax ID (check digit 0). */
const RESORT_ID = '0105555123450';
const at = (date: string, time = '12:00') => resortDateTime(date, time);
/** 00:10 resort time: when the daily close runs. */
const closeAt = (date: string) => resortDateTime(date, '00:10');
let clock = at('2027-01-05');

beforeEach(() => {
  clock = at('2027-01-05');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
  vi.stubEnv('PARTNER_PORTAL_ENABLED', 'true');
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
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
    return (error as { data?: { code?: string } }).data?.code ?? String(error);
  }
  return 'ok';
};

type Payee = 'company' | 'individual' | 'nonresident';

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  type User = typeof owner;
  const campaignId = await owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  /** An active partner with payout details (PromptPay) and, unless left out, tax details. */
  const partner = async (slug: string, options: { payee?: Payee | null; taxId?: string | null; method?: boolean; changedAt?: number } = {}) => {
    const id = await owner.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { name: `Partner ${slug}`, slug, campaignId });
    await owner.mutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus, { affiliateId: id, status: 'active' });
    const payee = options.payee === undefined ? 'company' : options.payee;
    const taxId = options.taxId === undefined ? (payee === 'company' ? COMPANY_ID : THAI_ID) : options.taxId;
    await t.run(ctx => ctx.db.insert('partnerPayoutProfiles', {
      affiliateId: id, termsVersion: 0, termsAcceptedAt: 0, revision: 1, changedAt: options.changedAt ?? at('2026-11-01'),
      ...(payee ? { payee, legalName: `Legal ${slug}`, address: '1 Beach Road' } : {}),
      ...(payee && taxId ? { taxId } : {}),
      ...(options.method === false ? {} : { method: { kind: 'promptpay' as const, id: '+66812345678' } }),
    }));
    return id;
  };
  let sales = 0;
  /** A payable sale with one earn line (or another kind) for the partner, written at `when`. */
  const line = (affiliateId: Id<'marketingAffiliates'>, amount: number, when: number, options: { kind?: 'earn' | 'reversal'; creditId?: Id<'affiliateCredits'>; stage?: 'payable' | 'review' } = {}) =>
    t.run(async ctx => {
      const creditId = options.creditId ?? await ctx.db.insert('affiliateCredits', {
        sourceKey: `test:${++sales}`, snapshot: { capturedAt: when, candidates: [], flags: [] }, affiliateId, state: 'approved',
        eligibleNet: 100_000, approvedNet: 100_000, eligible: true, revision: 1, createdAt: when, updatedAt: when, programVersion: 0,
        stage: options.stage ?? 'payable', payee: { kind: 'partner', affiliateId },
        parts: [{ category: 'spa', net: 100_000, rate: { kind: 'percent', bps: 1000 }, amount }], expected: amount,
      });
      await ctx.db.insert('referralLedger', { creditId, payeeKind: 'partner', affiliateId, kind: options.kind ?? 'earn', amount, programVersion: 0, createdAt: when, actor: 'test' });
      return creditId;
    });
  const current = () => owner.query(api.marketing.program.current, {});
  /** Saves a settings change, now or from a later resort date. */
  const saveSettings = async (edit: (settings: ProgrammeSettings) => void, effectiveFrom?: string) => {
    const now = await current();
    const settings = structuredClone(now.settings);
    edit(settings);
    return owner.mutation(api.marketing.program.save, {
      expectedVersion: now.version, expectedInForce: now.inForceVersion, settings, reason: 'Accountant confirmed', ...(effectiveFrom ? { effectiveFrom } : {}),
    });
  };
  /** The resort's tax ID and branch, which every run needs. */
  const resortTax = () => saveSettings(s => { s.payouts.resortTaxId = RESORT_ID; s.payouts.resortBranch = '00000'; });
  const close = async (date: string) => {
    clock = closeAt(date);
    await t.mutation(internal.marketing.statements.close, { cursor: null, at: clock });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const statements = (affiliateId?: Id<'marketingAffiliates'>) =>
    t.run(async ctx => (await ctx.db.query('affiliateStatements').take(100)).filter(row => !affiliateId || row.affiliateId === affiliateId));
  const lines = (affiliateId: Id<'marketingAffiliates'>) =>
    t.run(async ctx => (await ctx.db.query('referralLedger').take(100)).filter(row => row.affiliateId === affiliateId));
  const credit = (id: Id<'affiliateCredits'>) => t.run(ctx => ctx.db.get(id));
  const run = (who: User = owner, period?: string) => who.query(api.marketing.statements.run, period ? { period } : {});
  /** What the run's Mark paid sends: the rows whose checks pass and the total it showed. */
  const toPay = (view: NonNullable<Awaited<ReturnType<typeof run>>['run']>) => {
    const due = view.rows.filter(row => row.status === 'closed' && row.ready);
    return {
      period: view.periodTo,
      expected: due.map(row => ({ statementId: row.statementId, revision: row.revision })),
      expectedTotal: due.reduce((total, row) => total + (row.carry ? 0 : row.net), 0),
    };
  };
  const markPaid = async (who: User = owner, period?: string, transferRefs?: Record<string, string>, paidOn?: string) => {
    const view = (await run(who, period)).run!;
    const result = await who.mutation(api.marketing.statements.markPaid, {
      ...toPay(view), ...(transferRefs ? { transferRefs: transferRefs as Record<Id<'affiliateStatements'>, string> } : {}), ...(paidOn ? { paidOn } : {}),
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return result;
  };
  const recheck = (period = '2027-01-31') => owner.mutation(api.marketing.statements.recheck, { period });
  /**
   * What the Review commands write for a credit: the ledger write helper moves what a payee holds to
   * `target` with one line for the difference, and the credit takes the new fields.
   */
  const settle = (creditId: Id<'affiliateCredits'>, affiliateId: Id<'marketingAffiliates'>, target: number, note: string, fields: Partial<Doc<'affiliateCredits'>> = {}) =>
    t.run(async (ctx: MutationCtx) => {
      const credit = (await ctx.db.get(creditId))!;
      await settleTo(ctx, credit, { kind: 'partner', affiliateId }, target, PROGRAMME_DEFAULTS, 'finance@example.com', Date.now(), { lowerOnly: note === 'sale_closed', note });
      if (Object.keys(fields).length) await ctx.db.patch(creditId, fields);
    });
  const profile = (affiliateId: Id<'marketingAffiliates'>, fields: Partial<Doc<'partnerPayoutProfiles'>>) =>
    t.run(async ctx => {
      const row = await ctx.db.query('partnerPayoutProfiles').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).unique();
      await ctx.db.patch(row!._id, fields);
    });
  /** Paid statements' transfers per partner. */
  const paidTo = async (affiliateId: Id<'marketingAffiliates'>) =>
    (await statements(affiliateId)).filter(row => row.status === 'paid').reduce((total, row) => total + row.net, 0);
  const staff = async (role: 'manager' | 'marketer' | 'finance', name: string = role) => {
    const email = `${name}@example.com`;
    await owner.mutation(api.marketing.access.setGrant, { expectedGrant: null, email, role });
    const user = t.withIdentity({ emailVerified: true, email, tokenIdentifier: email });
    await user.mutation(api.marketing.access.claimInvite, {});
    return user;
  };
  /** A partner's own portal sign-in. */
  const portal = async (affiliateId: Id<'marketingAffiliates'>, name: string) => {
    await t.run(async ctx => {
      await ctx.db.patch(affiliateId, { portal: 'active' });
      await ctx.db.insert('partnerAccounts', { tokenIdentifier: `issuer|${name}`, subject: name, affiliateId, linkedVia: 'invite', linkedAt: 0 });
    });
    return t.withIdentity({ tokenIdentifier: `issuer|${name}`, subject: name });
  };
  return { t, owner, partner, line, saveSettings, resortTax, close, statements, lines, credit, run, toPay, markPaid, recheck, settle, profile, paidTo, staff, portal };
}

describe('payout periods and money rules', () => {
  it('closes calendar months on the 1st and two-week periods on Sundays', () => {
    expect(periodContaining('2027-02-14', 'monthly')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(periodEndingOn('2027-01-31', 'monthly')).toEqual({ from: '2027-01-01', to: '2027-01-31' });
    expect(periodEndingOn('2027-01-30', 'monthly')).toBeNull();
    expect(payByDate('2027-01-31', { schedule: 'monthly', payday: 5 })).toBe('2027-02-05');
    // Two-week periods run Monday to Sunday and pay on the Friday after.
    expect(periodEndingOn('2027-01-10', 'biweekly')).toEqual({ from: '2026-12-28', to: '2027-01-10' });
    expect(periodEndingOn('2027-01-03', 'biweekly')).toBeNull();
    expect(periodContaining('2027-01-20', 'biweekly')).toEqual({ from: '2027-01-11', to: '2027-01-24' });
    expect(payByDate('2027-01-10', { schedule: 'biweekly', payday: 5 })).toBe('2027-01-15');
  });

  it('sums lines by kind: commission, minus lines and a carried balance', () => {
    const start = at('2027-02-01', '00:00');
    expect(statementTotals([
      { kind: 'earn', amount: 80_000, createdAt: start + 1 },
      { kind: 'milestone', amount: -5_000, createdAt: start + 2 },
      { kind: 'reversal', amount: -20_000, createdAt: start + 3 },
      { kind: 'earn', amount: 30_000, createdAt: start - 1 },
    ], start)).toEqual({ commission: 75_000, reversals: -20_000, carriedIn: 30_000, gross: 85_000 });
    expect(closeStatus(-1, 50_000)).toBe('carried');
    expect(closeStatus(49_999, 50_000)).toBe('carried');
    expect(closeStatus(0, 50_000)).toBe('closed');
    expect(closeStatus(50_000, 50_000)).toBe('closed');
  });

  it('withholds by payee type; a Thai individual is entered by finance', () => {
    const rows = PROGRAMME_DEFAULTS.payouts.withholding;
    expect(withholdingFor('company', 782_000, rows)).toEqual({ payee: 'company', bps: 300, amount: 23_460, form: 'ภ.ง.ด.53', confirmed: true });
    expect(withholdingFor('nonresident', 10_001, rows)).toMatchObject({ bps: 1500, amount: 1_500 });
    expect(withholdingFor('individual', 514_000, rows)).toEqual({ payee: 'individual', bps: null, amount: 0, form: 'ภ.ง.ด.1 · 40(2)', confirmed: false });
    expect(withholdingFor('individual', 10_000, rows, { amount: 99_999, confirmed: true })).toMatchObject({ amount: 10_000, confirmed: true });
  });

  it('lists the checks that apply, and only payee checks when money goes out', () => {
    const base: CheckInput = {
      net: 100_000, reviewSales: 0, lateLines: 0, uncheckedLines: 0, method: 'promptpay', methods: ['promptpay', 'bank'], withholdingOn: true, issue50: true,
      payee: 'company', hasTaxId: true, withholding: withholdingFor('company', 100_000, PROGRAMME_DEFAULTS.payouts.withholding),
      changedAt: null, confirmedAt: null, now: at('2027-02-02'), resortTaxId: COMPANY_ID, resortBranch: '00000',
    };
    const failing = (input: Partial<CheckInput>) => statementChecks({ ...base, ...input }).filter(check => !check.ok).map(check => check.key);
    expect(statementChecks(base).map(check => check.key)).toEqual(['approved', 'method', 'tax', 'withholding', 'changed', 'resort']);
    expect(failing({})).toEqual([]);
    expect(failing({ method: 'wise' })).toEqual(['method']);
    expect(failing({ method: null })).toEqual(['method']);
    expect(failing({ payee: null, withholding: null })).toEqual(['tax', 'withholding']);
    expect(failing({ payee: 'nonresident', hasTaxId: false, withholding: withholdingFor('nonresident', 100_000, PROGRAMME_DEFAULTS.payouts.withholding) })).toEqual(['tax']);
    expect(failing({ payee: 'nonresident', hasTaxId: false, issue50: false, withholding: withholdingFor('nonresident', 100_000, PROGRAMME_DEFAULTS.payouts.withholding) })).toEqual([]);
    expect(failing({ changedAt: at('2027-01-31') })).toEqual(['changed']);
    expect(failing({ changedAt: at('2027-01-31'), confirmedAt: at('2027-02-01') })).toEqual([]);
    expect(failing({ changedAt: at('2027-01-20') })).toEqual([]);
    expect(failing({ reviewSales: 2, resortTaxId: '' })).toEqual(['approved', 'resort']);
    expect(statementChecks({ ...base, withholdingOn: false }).map(check => check.key)).toEqual(['approved', 'method', 'changed', 'resort']);
    expect(statementChecks({ ...base, net: 0 }).map(check => check.key)).toEqual(['approved', 'resort']);
    // A sale changed after close: listed while such lines exist, open until checked again.
    expect(failing({ lateLines: 2, uncheckedLines: 1 })).toEqual(['late']);
    expect(statementChecks({ ...base, lateLines: 2, uncheckedLines: 0 }).map(check => check.key)).toEqual(['approved', 'late', 'method', 'tax', 'withholding', 'changed', 'resort']);
    expect(statementChecks({ ...base, lateLines: 1, uncheckedLines: 1 }).find(check => check.key === 'late')!.detail).toBe('A sale changed after close — check again');
  });

  it('carries a changed statement under the minimum, ฿0 included, and numbers certificates per year', () => {
    expect(carriesAfterChange(0, 50_000)).toBe(true);
    expect(carriesAfterChange(-1, 0)).toBe(true);
    expect(carriesAfterChange(0, 0)).toBe(false);
    expect(carriesAfterChange(50_000, 50_000)).toBe(false);
    expect(certificateNumber('2027', 1)).toBe('2027/0001');
    expect(certificateNumber('2028', 12_345)).toBe('2028/12345');
  });
});

describe('closing statements', () => {
  it('closes a month the day after it ends, once per partner and period', async () => {
    const s = await setup();
    const kata = await s.partner('kata');
    await s.line(kata, 60_000, at('2027-01-10'));
    await s.line(kata, 20_000, at('2027-01-31', '23:59'));
    // A line from the new month waits for the next statement.
    const february = await s.line(kata, 10_000, at('2027-02-01', '00:05'));
    await s.close('2027-01-31');
    expect(await s.statements()).toEqual([]);
    await s.close('2027-02-01');
    await s.close('2027-02-01');
    const [statement, ...more] = await s.statements(kata);
    expect(more).toEqual([]);
    expect(statement).toMatchObject({
      periodFrom: '2027-01-01', periodTo: '2027-01-31', payBy: '2027-02-05', status: 'closed',
      commission: 80_000, reversals: 0, carriedIn: 0, gross: 80_000, net: 80_000, lineCount: 2, programVersion: 0, minPayout: 50_000, carryOver: true,
      payTo: { kind: 'promptpay', bank: 'PromptPay', account: '···5678' },
    });
    expect(statement!.withholding).toBeUndefined();
    const assigned = (await s.lines(kata)).map(row => [row.amount, row.statementId ?? null]);
    expect(assigned).toEqual([[60_000, statement!._id], [20_000, statement!._id], [10_000, null]]);
    expect(february).toBeTruthy();
  });

  it('closes every two weeks, ending Sunday, by the schedule in force', async () => {
    const s = await setup();
    await s.saveSettings(settings => { settings.payouts.schedule = 'biweekly'; });
    const desk = await s.partner('desk');
    await s.line(desk, 70_000, at('2027-01-06'));
    await s.close('2027-01-10');
    expect(await s.statements()).toEqual([]);
    await s.close('2027-01-11');
    expect(await s.statements(desk)).toEqual([expect.objectContaining({ periodFrom: '2026-12-28', periodTo: '2027-01-10', payBy: '2027-01-15', status: 'closed', gross: 70_000 })]);
  });

  it('carries a balance under the minimum, then releases it with the next one', async () => {
    const s = await setup();
    const small = await s.partner('small');
    await s.line(small, 30_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const [carried] = await s.statements(small);
    expect(carried).toMatchObject({ status: 'carried', gross: 30_000, net: 0, carriedTo: '2027-02-28', lineCount: 1 });
    expect((await s.lines(small)).every(row => row.statementId === undefined)).toBe(true);
    await s.line(small, 40_000, at('2027-02-10'));
    await s.close('2027-03-01');
    const next = (await s.statements(small)).find(row => row.periodTo === '2027-02-28');
    expect(next).toMatchObject({ status: 'closed', commission: 40_000, carriedIn: 30_000, gross: 70_000, lineCount: 2 });
    expect((await s.lines(small)).every(row => row.statementId === next!._id)).toBe(true);
  });

  it('nets a refund after payment as a minus line next time; paid lines never change', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const sale = await s.line(kata, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    await s.markPaid();
    const paidLines = await s.lines(kata);
    // The guest is refunded in February: a reversal line, beside a new sale.
    await s.line(kata, -20_000, at('2027-02-03'), { kind: 'reversal', creditId: sale });
    await s.line(kata, 80_000, at('2027-02-12'));
    await s.close('2027-03-01');
    const february = (await s.statements(kata)).find(row => row.periodTo === '2027-02-28');
    expect(february).toMatchObject({ status: 'closed', commission: 80_000, reversals: -20_000, carriedIn: 0, gross: 60_000 });
    const after = await s.lines(kata);
    expect(after.slice(0, paidLines.length)).toEqual(paidLines);
  });

  it('carries a negative balance as a minus', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const sale = await s.line(kata, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    await s.markPaid();
    await s.line(kata, -100_000, at('2027-02-03'), { kind: 'reversal', creditId: sale });
    await s.line(kata, 40_000, at('2027-02-12'));
    await s.close('2027-03-01');
    expect((await s.statements(kata)).find(row => row.periodTo === '2027-02-28')).toMatchObject({ status: 'carried', gross: -60_000, carriedTo: '2027-03-31' });
    await s.line(kata, 120_000, at('2027-03-12'));
    await s.close('2027-04-01');
    expect((await s.statements(kata)).find(row => row.periodTo === '2027-03-31')).toMatchObject({ status: 'closed', commission: 120_000, carriedIn: -60_000, gross: 60_000 });
  });

  it('does nothing while the programme switch is off', async () => {
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', '');
    const s = await setup();
    const kata = await s.partner('kata');
    await s.line(kata, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    expect(await s.statements()).toEqual([]);
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.recheck, { period: '2027-01-31' }))).toBe('refused');
  });
});

describe('withholding and checks', () => {
  it('withholds 3% from a company and 15% from a non-resident; a Thai individual needs the accountant', async () => {
    vi.stubEnv('AFFILIATE_WITHHOLDING_ENABLED', 'true');
    const s = await setup();
    await s.resortTax();
    const company = await s.partner('kata', { payee: 'company' });
    const abroad = await s.partner('lotus', { payee: 'nonresident', taxId: null });
    const person = await s.partner('somchai', { payee: 'individual' });
    await s.line(company, 782_000, at('2027-01-10'));
    await s.line(abroad, 100_000, at('2027-01-10'));
    await s.line(person, 514_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const view = (await s.run()).run!;
    const row = (name: string) => view.rows.find(item => item.name === name)!;
    expect(row('Partner kata')).toMatchObject({ withholding: { payee: 'company', bps: 300, amount: 23_460, form: 'ภ.ง.ด.53' }, net: 758_540, payeeLabel: 'Company · 3%' });
    // A non-resident's 15% needs a tax ID for the 50 ทวิ.
    expect(row('Partner lotus')).toMatchObject({ withholding: { amount: 15_000 }, net: 85_000 });
    expect(row('Partner lotus').checks.find(check => check.key === 'tax')).toMatchObject({ ok: false });
    expect(row('Partner somchai')).toMatchObject({ withholding: { payee: 'individual', bps: null, amount: 0, confirmed: false }, payeeLabel: 'Individual · 40(2)' });
    expect(view.ready).toBe(false);
    expect(view.checks.filter(check => !check.ok).map(check => check.key)).toEqual(['tax', 'withholding']);
    // Finance enters the 40(2) amount the accountant confirms.
    const somchai = row('Partner somchai');
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.setWithholding, { statementId: row('Partner kata').statementId, amount: 0, expectedRevision: row('Partner kata').revision }))).toBe('refused');
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.setWithholding, { statementId: somchai.statementId, amount: 514_001, expectedRevision: somchai.revision }))).toBe('INVALID_AMOUNT');
    await s.owner.mutation(api.marketing.statements.setWithholding, { statementId: somchai.statementId, amount: 5_140, expectedRevision: somchai.revision });
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.setWithholding, { statementId: somchai.statementId, amount: 0, expectedRevision: somchai.revision }))).toBe('STALE_STATEMENT');
    expect((await s.run()).run!.rows.find(item => item.name === 'Partner somchai')).toMatchObject({ withholding: { amount: 5_140, confirmed: true }, net: 508_860 });
  });

  it('switch off: no withholding, no tax checks and no 50 ทวิ', async () => {
    const s = await setup();
    await s.resortTax();
    const company = await s.partner('kata', { payee: 'company' });
    await s.line(company, 782_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const view = (await s.run()).run!;
    expect(view.rows[0]).toMatchObject({ withholding: null, net: 782_000 });
    expect(view.checks.map(check => check.key)).toEqual(['approved', 'method', 'changed', 'resort']);
    await s.markPaid();
    const [paid] = await s.statements(company);
    expect(paid).toMatchObject({ status: 'paid', certificate: false });
    expect(paid!.withholding).toBeUndefined();
  });

  it('blocks on missing details, changed details, credits back in Review and the resort tax ID', async () => {
    const s = await setup();
    const noMethod = await s.partner('nomethod', { method: false });
    const changed = await s.partner('changed', { changedAt: at('2027-01-30') });
    const reviewed = await s.partner('reviewed');
    await s.line(noMethod, 100_000, at('2027-01-10'));
    await s.line(changed, 100_000, at('2027-01-10'));
    await s.line(reviewed, 100_000, at('2027-01-10'), { stage: 'review' });
    await s.close('2027-02-01');
    let view = (await s.run()).run!;
    const failing = (name: string) => view.rows.find(row => row.name === name)!.checks.filter(check => !check.ok).map(check => check.key);
    expect(failing('Partner nomethod')).toEqual(['method', 'resort']);
    expect(failing('Partner changed')).toEqual(['changed', 'resort']);
    expect(failing('Partner reviewed')).toEqual(['approved', 'resort']);
    expect(view.rows.find(row => row.name === 'Partner changed')!.checks.find(check => check.key === 'changed')!.detail).toBe('Payout details changed 1 day ago · confirm with the partner');
    expect(await reasonOf(s.markPaid())).toBe('NOT_READY');
    // Each is fixed: payout details added, the change confirmed with the partner, the sale approved, the tax ID set.
    await s.resortTax();
    await s.t.run(async ctx => {
      const profile = await ctx.db.query('partnerPayoutProfiles').withIndex('by_affiliateId', q => q.eq('affiliateId', noMethod)).unique();
      await ctx.db.patch(profile!._id, { method: { kind: 'bank', bank: '004', accountNo: '1234567890', accountName: 'No Method' }, changedAt: at('2027-01-01') });
      for (const credit of await ctx.db.query('affiliateCredits').take(10)) if (credit.stage === 'review') await ctx.db.patch(credit._id, { stage: 'payable' });
    });
    const row = (await s.run()).run!.rows.find(item => item.name === 'Partner changed')!;
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.confirmDetails, { statementId: row.statementId, expectedRevision: row.revision, reason: ' ' }))).toBe('INVALID_REASON');
    await s.owner.mutation(api.marketing.statements.confirmDetails, { statementId: row.statementId, expectedRevision: row.revision, reason: 'Called on LINE' });
    expect(await s.owner.mutation(api.marketing.statements.recheck, { period: '2027-01-31' })).toEqual({ open: 0 });
    view = (await s.run()).run!;
    expect(view.ready).toBe(true);
    expect(view.rows.find(item => item.name === 'Partner nomethod')!.payTo).toEqual({ kind: 'bank', bank: 'KBANK', account: '···7890' });
  });
});

describe('mark paid', () => {
  it('pays the run only when ready and current, moves credits to paid, and undoes within 10 minutes', async () => {
    vi.stubEnv('AFFILIATE_WITHHOLDING_ENABLED', 'true');
    const s = await setup();
    const kata = await s.partner('kata');
    const somchai = await s.partner('somchai', { payee: 'individual' });
    const small = await s.partner('small');
    const kataSale = await s.line(kata, 782_000, at('2027-01-10'));
    await s.line(somchai, 514_000, at('2027-01-12'));
    await s.line(small, 20_000, at('2027-01-12'));
    await s.close('2027-02-01');
    expect(await reasonOf(s.markPaid())).toBe('NOT_READY');
    await s.resortTax();
    const person = (await s.run()).run!.rows.find(row => row.name === 'Partner somchai')!;
    await s.owner.mutation(api.marketing.statements.setWithholding, { statementId: person.statementId, amount: 0, expectedRevision: person.revision });
    let view = (await s.run()).run!;
    expect(view).toMatchObject({ ready: true, paid: false, totals: { statements: 2, carried: 1, carriedAmount: 20_000, transfer: 758_540 + 514_000, withheld: 23_460, certificates: 1 } });
    // A stale view is refused: the statements on screen must be the ones paid.
    const stale = view.rows.filter(row => row.status === 'closed').map(row => ({ statementId: row.statementId, revision: row.revision - 1 }));
    const total = 758_540 + 514_000;
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.markPaid, { period: view.periodTo, expected: stale, expectedTotal: total }))).toBe('STALE_STATEMENT');
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.markPaid, { period: view.periodTo, expected: [], expectedTotal: total }))).toBe('STALE_STATEMENT');
    // The total on screen must be the total paid.
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.markPaid, { ...s.toPay(view), expectedTotal: total + 1 }))).toBe('STALE_STATEMENT');
    const kataRow = view.rows.find(row => row.name === 'Partner kata')!;
    expect(await s.markPaid(s.owner, undefined, { [kataRow.statementId]: ' KB-2702-0412 ' })).toEqual({ statements: 2, carried: 0, total });
    view = (await s.run()).run!;
    expect(view).toMatchObject({ paid: true, ready: false, paidByEmail: 'owner@example.com', undoUntil: clock + 10 * 60_000 });
    expect(view.rows.find(row => row.name === 'Partner kata')).toMatchObject({ status: 'paid', transferRef: 'KB-2702-0412', certificate: true });
    expect(view.rows.find(row => row.name === 'Partner small')).toMatchObject({ status: 'carried' });
    expect((await s.credit(kataSale))?.stage).toBe('paid');
    expect(await reasonOf(s.markPaid())).toBe('NOTHING_TO_PAY');
    // Undo inside the window: back to "to pay", credits back to payable.
    clock += 5 * 60_000;
    expect(await s.owner.mutation(api.marketing.statements.undoPaid, { period: view.periodTo })).toEqual({ statements: 2 });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await s.statements(kata))[0]).toMatchObject({ status: 'closed' });
    expect((await s.statements(kata))[0]!.paidAt).toBeUndefined();
    expect((await s.credit(kataSale))?.stage).toBe('payable');
    // Paid again; after 10 minutes Undo is gone.
    await s.markPaid();
    clock += 10 * 60_000 + 1;
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.undoPaid, { period: view.periodTo }))).toBe('UNDO_EXPIRED');
    const history = await s.t.run(async ctx => (await ctx.db.query('recordChanges').take(100)).filter(row => row.entityType === 'affiliateStatement').map(row => `${row.kind}:${row.actor}:${row.reason ?? ''}`));
    expect(history).toEqual(expect.arrayContaining([
      'paid:owner@example.com:Transferred in the bank', 'unpaid:owner@example.com:Undo', 'withholding_set:owner@example.com:Amount confirmed by the accountant',
      'closed:system:affiliate:Period closed', 'carried:system:affiliate:Under the minimum payout',
    ]));
  });

  it('is for payouts roles only', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    await s.line(kata, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const marketer = await s.staff('marketer');
    const manager = await s.staff('manager');
    const finance = await s.staff('finance');
    expect(await reasonOf(s.run(marketer))).toBe('not_authorized');
    expect(await reasonOf(s.run(manager))).toBe('not_authorized');
    const statementId = (await s.statements(kata))[0]!._id;
    expect(await reasonOf(manager.query(api.marketing.statements.printData, { statementId }))).toBe('not_authorized');
    expect(await reasonOf(manager.mutation(api.marketing.statements.markPaid, { period: '2027-01-31', expected: [], expectedTotal: 0 }))).toBe('not_authorized');
    expect(await s.markPaid(finance)).toMatchObject({ statements: 1 });
    // The finance print view shows the full tax ID and account number.
    const print = await finance.query(api.marketing.statements.printData, { statementId });
    expect(print).toMatchObject({ payee: { taxId: COMPANY_ID, legalName: 'Legal kata' }, account: { bank: 'PromptPay', account: '+66812345678' }, payer: { taxId: RESORT_ID, branch: '00000' } });
    expect(print!.lines).toEqual([expect.objectContaining({ kind: 'earn', amount: 100_000, categories: ['spa'] })]);
  });
});

describe('partner portal', () => {
  it('reads only the partner\'s own statements, masked; the certificate shows their own full tax ID', async () => {
    vi.stubEnv('AFFILIATE_WITHHOLDING_ENABLED', 'true');
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const other = await s.partner('other');
    await s.line(kata, 782_000, at('2027-01-10'));
    await s.line(other, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const anna = await s.portal(kata, 'anna');
    clock = at('2027-02-02');
    await s.line(kata, 12_000, at('2027-02-02'));
    let mine = await anna.query(api.marketing.statements.portalStatements, {});
    expect(mine.open).toMatchObject({ periodFrom: '2027-02-01', periodTo: '2027-02-28', closesOn: '2027-03-01', payBy: '2027-03-05', soFar: 12_000, minPayout: 50_000 });
    expect(mine.statements).toEqual([expect.objectContaining({ periodTo: '2027-01-31', status: 'closed', gross: 782_000, reference: 'AFF-20270131-kata' })]);
    const own = mine.statements[0]!.statementId;
    const theirs = (await s.statements(other))[0]!._id;
    expect(await reasonOf(anna.query(api.marketing.statements.portalStatement, { statementId: theirs }))).toBe('NOT_FOUND');
    expect(await reasonOf(anna.query(api.marketing.statements.portalPrintData, { statementId: theirs }))).toBe('NOT_FOUND');
    const statement = await anna.query(api.marketing.statements.portalStatement, { statementId: own });
    expect(statement.payee?.taxId).toBe('0-1055-•••••-••-1');
    expect(JSON.stringify(statement)).not.toContain(COMPANY_ID);
    expect(JSON.stringify(statement)).not.toContain('+66812345678');
    // No certificate until it is paid.
    expect(await reasonOf(anna.query(api.marketing.statements.portalPrintData, { statementId: own }))).toBe('NO_CERTIFICATE');
    await s.markPaid();
    mine = await anna.query(api.marketing.statements.portalStatements, {});
    expect(mine.statements[0]).toMatchObject({ status: 'paid', certificate: true, withholding: { amount: 23_460 }, net: 758_540 });
    const certificate = await anna.query(api.marketing.statements.portalPrintData, { statementId: own });
    expect(certificate.payee).toMatchObject({ taxId: COMPANY_ID, legalName: 'Legal kata', address: '1 Beach Road' });
    expect(certificate.payer).toMatchObject({ taxId: RESORT_ID, branch: '00000' });
    // The portal is closed to staff identities and while the switch is off.
    expect(await reasonOf(s.owner.query(api.marketing.statements.portalStatements, {}))).toBe('refused');
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', '');
    expect(await anna.query(api.marketing.statements.portalStatements, {})).toEqual({ enabled: false, withholdingEnabled: true, open: null, statements: [] });
  });
});

describe('sales that change after close', () => {
  it('a pick change after close: the first partner nets ฿0 and carries, the new partner is paid once on their own statement', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const lotus = await s.partner('lotus');
    const sale = await s.line(kata, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    // Review › Change after close: kata's commission is reversed, lotus earns it, both as open lines.
    clock = at('2027-02-02');
    await s.settle(sale, kata, 0, 'pick_changed');
    await s.settle(sale, lotus, 100_000, 'pick_changed', { payee: { kind: 'partner', affiliateId: lotus }, affiliateId: lotus });
    let view = (await s.run()).run!;
    expect(view.rows).toEqual([expect.objectContaining({ name: 'Partner kata', status: 'closed', commission: 100_000, reversals: -100_000, gross: 0, net: 0, carry: true, ready: false, lineCount: 2 })]);
    expect(view.checks.find(check => check.key === 'late')).toMatchObject({ ok: false, failing: [{ name: 'Partner kata', detail: 'A sale changed after close — check again' }] });
    expect(await reasonOf(s.markPaid())).toBe('NOT_READY');
    // Check again: the change is in the total, and Mark paid carries the statement instead of paying it.
    clock = at('2027-02-03');
    await s.recheck();
    view = (await s.run()).run!;
    expect(view.rows[0]).toMatchObject({ ready: true, carry: true, net: 0 });
    expect(await s.markPaid()).toEqual({ statements: 0, carried: 1, total: 0 });
    const [carried] = await s.statements(kata);
    expect(carried).toMatchObject({ status: 'carried', gross: 0, net: 0, carriedTo: '2027-02-28', lineCount: 2 });
    expect((await s.lines(kata)).every(row => row.statementId === undefined)).toBe(true);
    // The moved credit is lotus's: kata's run never marks it paid.
    expect((await s.credit(sale))?.stage).toBe('payable');
    // February: lotus's statement pays the sale once; kata's carried lines settle at ฿0.
    await s.close('2027-03-01');
    expect((await s.statements(lotus))).toEqual([expect.objectContaining({ periodTo: '2027-02-28', status: 'closed', commission: 100_000, gross: 100_000 })]);
    expect((await s.statements(kata)).find(row => row.periodTo === '2027-02-28')).toMatchObject({ status: 'closed', carriedIn: 100_000, reversals: -100_000, gross: 0 });
    expect(await s.markPaid()).toMatchObject({ statements: 2, total: 100_000 });
    expect(await s.paidTo(kata)).toBe(0);
    expect(await s.paidTo(lotus)).toBe(100_000);
    expect((await s.credit(sale))?.stage).toBe('paid');
  });

  it('a reject after close takes the commission off the statement still to pay', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const rejected = await s.line(kata, 100_000, at('2027-01-10'));
    const kept = await s.line(kata, 60_000, at('2027-01-12'));
    await s.close('2027-02-01');
    clock = at('2027-02-02');
    await s.settle(rejected, kata, 0, 'rejected', { stage: 'void', state: 'rejected', expected: 0 });
    expect((await s.run()).run!.rows[0]).toMatchObject({ gross: 60_000, reversals: -100_000, net: 60_000, carry: false, ready: false });
    await s.recheck();
    expect(await s.markPaid()).toEqual({ statements: 1, carried: 0, total: 60_000 });
    const [paid] = await s.statements(kata);
    expect(paid).toMatchObject({ status: 'paid', commission: 160_000, reversals: -100_000, gross: 60_000, net: 60_000, lineCount: 3 });
    expect((await s.lines(kata)).every(row => row.statementId === paid!._id)).toBe(true);
    expect((await s.credit(rejected))?.stage).toBe('void');
    expect((await s.credit(kept))?.stage).toBe('paid');
  });

  it('a full refund after close: the rest is paid, and a statement left under the minimum carries', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const lotus = await s.partner('lotus');
    const refunded = await s.line(kata, 100_000, at('2027-01-10'));
    await s.line(kata, 70_000, at('2027-01-11'));
    const only = await s.line(lotus, 80_000, at('2027-01-12'));
    await s.close('2027-02-01');
    clock = at('2027-02-02');
    await s.settle(refunded, kata, 0, 'sale_closed');
    await s.settle(only, lotus, 0, 'sale_closed');
    await s.recheck();
    const view = (await s.run()).run!;
    expect(view.rows.map(row => [row.name, row.gross, row.net, row.carry])).toEqual([['Partner kata', 70_000, 70_000, false], ['Partner lotus', 0, 0, true]]);
    expect(await s.markPaid()).toEqual({ statements: 1, carried: 1, total: 70_000 });
    expect(await s.paidTo(kata)).toBe(70_000);
    expect((await s.statements(lotus))[0]).toMatchObject({ status: 'carried', gross: 0 });
  });

  it('refuses Mark paid when a sale changes after the run was read', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const lotus = await s.partner('lotus');
    const sale = await s.line(kata, 100_000, at('2027-01-10'));
    await s.line(lotus, 90_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const view = (await s.run()).run!;
    const sent = s.toPay(view);
    expect(sent.expectedTotal).toBe(190_000);
    clock = at('2027-02-02');
    await s.settle(sale, kata, 60_000, 'money_dropped');
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.markPaid, sent))).toBe('STALE_STATEMENT');
    // Checked again, the screen shows the new total and that is what is paid.
    await s.recheck();
    const fresh = s.toPay((await s.run()).run!);
    expect(fresh.expectedTotal).toBe(150_000);
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.markPaid, { ...fresh, expectedTotal: 190_000 }))).toBe('STALE_STATEMENT');
    expect(await s.owner.mutation(api.marketing.statements.markPaid, fresh)).toEqual({ statements: 2, carried: 0, total: 150_000 });
  });
});

describe('frozen at payment', () => {
  it('prints the partner\'s and the resort\'s details as paid, whatever changes later', async () => {
    vi.stubEnv('AFFILIATE_WITHHOLDING_ENABLED', 'true');
    const s = await setup();
    await s.resortTax();
    const branch = async (legalName: string, address: string) => s.t.run(async (ctx: MutationCtx) => {
      const id = await seedTestBranch(ctx, RESORT_BRANCH_KEY);
      const row = (await ctx.db.get(id))!;
      await ctx.db.patch(id, { issuer: { ...row.issuer, legalName, address } });
    });
    await branch('Samui Resort Co., Ltd.', '9 Hill Road');
    const kata = await s.partner('kata');
    await s.line(kata, 782_000, at('2027-01-10'));
    await s.close('2027-02-01');
    await s.markPaid();
    const statementId = (await s.statements(kata))[0]!._id;
    // Later the partner changes their tax and payout details, and the resort its name and tax ID.
    clock = at('2027-03-01');
    await s.profile(kata, { payee: 'individual', legalName: 'Somchai Kata', taxId: THAI_ID, taxBranch: '', address: '2 New Road', method: { kind: 'bank', bank: '004', accountNo: '9876543210', accountName: 'Somchai Kata' } });
    await branch('New Owner Co., Ltd.', '1 Other Road');
    await s.saveSettings(settings => { settings.payouts.resortTaxId = COMPANY_ID; settings.payouts.resortBranch = '00001'; });
    const print = (await s.owner.query(api.marketing.statements.printData, { statementId }))!;
    expect(print.payee).toEqual({ payee: 'company', legalName: 'Legal kata', taxId: COMPANY_ID, taxBranch: '', address: '1 Beach Road' });
    expect(print.payer).toEqual({ name: 'Samui Resort Co., Ltd.', address: '9 Hill Road', taxId: RESORT_ID, branch: '00000' });
    expect(print.account).toEqual({ kind: 'promptpay', bank: 'PromptPay', account: '+66812345678', name: 'Legal kata' });
    const anna = await s.portal(kata, 'anna');
    const certificate = await anna.query(api.marketing.statements.portalPrintData, { statementId });
    expect(certificate.payee).toMatchObject({ payee: 'company', legalName: 'Legal kata', taxId: COMPANY_ID, address: '1 Beach Road' });
    expect(certificate.payer).toMatchObject({ name: 'Samui Resort Co., Ltd.', taxId: RESORT_ID });
    const statement = await anna.query(api.marketing.statements.portalStatement, { statementId });
    expect(statement.payee?.taxId).toBe('0-1055-•••••-••-1');
    expect(JSON.stringify(statement)).not.toContain('+66812345678');
  });
});

describe('the period that closes', () => {
  it('closes January on 1 February when two-week periods start that day', async () => {
    const s = await setup();
    await s.saveSettings(settings => { settings.payouts.schedule = 'biweekly'; }, '2027-02-01');
    const kata = await s.partner('kata');
    await s.line(kata, 70_000, at('2027-01-10'));
    await s.line(kata, 60_000, at('2027-02-03'));
    await s.close('2027-02-01');
    expect(await s.statements(kata)).toEqual([expect.objectContaining({ periodFrom: '2027-01-01', periodTo: '2027-01-31', payBy: '2027-02-05', gross: 70_000 })]);
    // The first two-week period ends on Sunday 7 February.
    await s.close('2027-02-08');
    expect((await s.statements(kata)).find(row => row.periodTo === '2027-02-07')).toMatchObject({ periodFrom: '2027-01-25', payBy: '2027-02-12', gross: 60_000 });
  });

  it('closes the last two-week period when monthly periods start the next day', async () => {
    const s = await setup();
    await s.saveSettings(settings => { settings.payouts.schedule = 'biweekly'; });
    await s.saveSettings(settings => { settings.payouts.schedule = 'monthly'; }, '2027-02-08');
    const kata = await s.partner('kata');
    await s.line(kata, 70_000, at('2027-01-27'));
    await s.close('2027-02-08');
    expect(await s.statements(kata)).toEqual([expect.objectContaining({ periodFrom: '2027-01-25', periodTo: '2027-02-07', payBy: '2027-02-12', gross: 70_000 })]);
  });
});

describe('credits follow the money', () => {
  it('pays a credit that went back to Review and was approved again after its money was paid', async () => {
    vi.stubEnv('SITE_URL', 'https://example.com');
    clock = Date.parse('2026-11-07T10:00:00Z');
    const s = await setup();
    await s.saveSettings(settings => { settings.payouts.minPayout = 0; settings.payouts.resortTaxId = RESORT_ID; settings.payouts.resortBranch = '00000'; });
    const anna = await s.partner('anna');
    await s.t.run(ctx => ctx.db.patch(anna, { partnerType: 'desk' }));
    const { couponId } = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: 'STAY100', benefit: { kind: 'fixed', amount: 10_000 }, scope: 'accommodation' });
    await s.owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
    await s.owner.mutation(api.marketing.commands.assignCoupon.assignCoupon, { affiliateId: anna, couponId });
    await s.t.run(ctx => ctx.db.insert('properties', {
      slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 100_000, currency: 'THB', maxGuests: 4,
      bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    }));
    const { bookingId } = await s.t.mutation(api.bookings.bookings.create, {
      propertySlug: 'villa', guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66811112222', checkIn: '2026-11-10', checkOut: '2026-11-12', guests: 2, couponCode: 'STAY100',
    });
    const booking = (await s.t.run(ctx => ctx.db.get(bookingId)))!;
    await s.owner.mutation(api.bookings.commands.recordPayment.recordPayment, {
      bookingId, expectedRevision: booking.revision ?? 0, expectedAmount: booking.total - (booking.amountPaid ?? 0), method: 'cash', idempotencyKey: `payment-${bookingId}`,
    });
    const credit = () => s.t.run(async ctx => (await ctx.db.query('affiliateCredits').withIndex('by_sourceKey', q => q.eq('sourceKey', `booking:${bookingId}`)).unique())!);
    const sweep = async () => {
      await s.t.mutation(internal.marketing.referralLedger.release, { phase: 'complete', cursor: null, sweepAt: clock });
      await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    const moveMoney = (fields: { paymentStatus: 'pending' | 'paid' }, unlinked = false) => s.t.run(async (ctx: MutationCtx) => {
      await ctx.db.patch(bookingId, fields);
      await syncAffiliateCredit(ctx, { bookingId }, 'system:affiliate', unlinked ? 'payment_unlinked' : undefined);
    });
    // Paid, stayed, past the hold: payable with one earn line, closed into November and paid.
    clock = Date.parse('2026-11-13T03:00:00Z');
    await sweep();
    clock = (await credit()).releaseAt!;
    await sweep();
    expect((await credit()).stage).toBe('payable');
    await s.close('2026-12-01');
    await s.markPaid();
    expect((await credit()).stage).toBe('paid');
    // A payment row is moved off the sale and back: Review, then approved again. Nothing more is owed.
    clock = at('2026-12-03');
    await moveMoney({ paymentStatus: 'pending' }, true);
    expect(await credit()).toMatchObject({ stage: 'review', state: 'pending' });
    await moveMoney({ paymentStatus: 'paid' });
    const reopened = await credit();
    await s.owner.mutation(api.marketing.commands.reviewCredit.reviewCredit, { creditId: reopened._id, expectedRevision: reopened.revision, decision: 'approved', reason: 'Payment checked', affiliateId: anna });
    expect((await credit()).stage).toBe('on_hold');
    await sweep();
    expect((await credit()).stage).toBe('payable');
    expect((await s.lines(anna)).map(line => line.kind)).toEqual(['earn']);
    // Its only line is on a paid statement: the next close settles it.
    await s.close('2027-01-01');
    expect(await credit()).toMatchObject({ stage: 'paid' });
  });

  it('reports what is closed but unpaid, per partner', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const lotus = await s.partner('lotus', { method: false });
    await s.line(kata, 100_000, at('2027-01-10'));
    await s.line(lotus, 90_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const unpaid = () => s.t.run(async ctx => [...(await closedUnpaidByPartner(ctx)).totals.entries()]);
    expect(await unpaid()).toEqual(expect.arrayContaining([[kata, 100_000], [lotus, 90_000]]));
    await s.markPaid();
    expect(await unpaid()).toEqual([[lotus, 90_000]]);
  });
});

describe('each row on its own checks', () => {
  it('pays the partners whose checks pass; a blocked partner waits and is paid later', async () => {
    vi.stubEnv('AFFILIATE_WITHHOLDING_ENABLED', 'true');
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const abroad = await s.partner('lotus', { payee: 'nonresident', taxId: null });
    await s.line(kata, 782_000, at('2027-01-10'));
    await s.line(abroad, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    let view = (await s.run()).run!;
    expect(view.ready).toBe(false);
    expect(view.rows.map(row => [row.name, row.ready])).toEqual([['Partner kata', true], ['Partner lotus', false]]);
    expect(await s.markPaid()).toEqual({ statements: 1, carried: 0, total: 758_540 });
    view = (await s.run()).run!;
    expect(view).toMatchObject({ paid: false, paidByEmail: 'owner@example.com' });
    expect(view.rows.map(row => [row.name, row.status])).toEqual([['Partner kata', 'paid'], ['Partner lotus', 'closed']]);
    // February closes; the Payouts tab points back to January, still unpaid.
    await s.line(kata, 90_000, at('2027-02-10'));
    await s.close('2027-03-01');
    const latest = await s.run();
    expect(latest.run!.periodTo).toBe('2027-02-28');
    expect(latest.unpaidEarlier).toEqual(['2027-01-31']);
    // The partner adds their tax ID; January's last row is paid.
    await s.profile(abroad, { taxId: '1234567890' });
    expect(await s.markPaid(s.owner, '2027-01-31')).toEqual({ statements: 1, carried: 0, total: 85_000 });
    expect((await s.run(s.owner, '2027-01-31')).run!.paid).toBe(true);
    expect((await s.run()).unpaidEarlier).toEqual([]);
  });

  it('shows no run for a period without statements', async () => {
    const s = await setup();
    const kata = await s.partner('kata');
    await s.line(kata, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    expect((await s.run(s.owner, '2026-06-30')).run).toBeNull();
  });
});

describe('50 ทวิ numbers, transfer date and Undo', () => {
  it('numbers certificates in order within the resort year, from the transfer date; Undo never gives a number back', async () => {
    vi.stubEnv('AFFILIATE_WITHHOLDING_ENABLED', 'true');
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const lotus = await s.partner('lotus');
    await s.line(kata, 782_000, at('2027-01-10'));
    await s.line(lotus, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    clock = at('2027-02-04');
    const view = (await s.run()).run!;
    expect(view.closedOn).toBe('2027-02-01');
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.markPaid, { ...s.toPay(view), paidOn: '2027-02-05' }))).toBe('INVALID_DATE');
    expect(await reasonOf(s.owner.mutation(api.marketing.statements.markPaid, { ...s.toPay(view), paidOn: '2027-01-31' }))).toBe('INVALID_DATE');
    await s.markPaid(s.owner, undefined, undefined, '2027-02-03');
    const numbers = async () => (await s.statements()).filter(row => row.periodTo === '2027-01-31').map(row => [row.affiliateId, row.certificateNo ?? null, row.paidOn ?? null]);
    expect(await numbers()).toEqual([[kata, '2027/0001', '2027-02-03'], [lotus, '2027/0002', '2027-02-03']]);
    // Undone: the numbers stay used (voided); paying again gives the next ones.
    await s.owner.mutation(api.marketing.statements.undoPaid, { period: '2027-01-31' });
    await s.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await s.statements(kata))[0]).toMatchObject({ status: 'closed', voidedCertificateNos: ['2027/0001'] });
    expect((await s.statements(kata))[0]!.certificateNo).toBeUndefined();
    await s.markPaid();
    expect(await numbers()).toEqual([[kata, '2027/0003', '2027-02-04'], [lotus, '2027/0004', '2027-02-04']]);
    const anna = await s.portal(kata, 'anna');
    const own = (await s.statements(kata))[0]!._id;
    expect((await anna.query(api.marketing.statements.portalPrintData, { statementId: own })).statement).toMatchObject({ certificateNo: '2027/0003', paidOn: '2027-02-04' });
    // A new resort year starts again at 0001.
    await s.line(kata, 100_000, at('2027-12-10'));
    await s.close('2028-01-01');
    clock = at('2028-01-04');
    await s.markPaid();
    expect((await s.statements(kata)).find(row => row.periodTo === '2027-12-31')).toMatchObject({ certificateNo: '2028/0001', paidOn: '2028-01-04' });
  });

  it('lets only the person who marked it paid, or the owner, undo it', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    await s.line(kata, 100_000, at('2027-01-10'));
    await s.close('2027-02-01');
    const finance = await s.staff('finance');
    const other = await s.staff('finance', 'accounts');
    await s.markPaid(finance);
    expect((await s.run(finance)).run!.undoUntil).toBe(clock + 10 * 60_000);
    expect((await s.run(other)).run!.undoUntil).toBeNull();
    expect(await reasonOf(other.mutation(api.marketing.statements.undoPaid, { period: '2027-01-31' }))).toBe('not_authorized');
    expect((await s.run(s.owner)).run!.undoUntil).toBe(clock + 10 * 60_000);
    expect(await s.owner.mutation(api.marketing.statements.undoPaid, { period: '2027-01-31' })).toEqual({ statements: 1 });
  });
});

describe('the portal and the run agree', () => {
  it('shows the same amounts for a statement still to pay, before and after Check again', async () => {
    vi.stubEnv('AFFILIATE_WITHHOLDING_ENABLED', 'true');
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata', { payee: null });
    await s.line(kata, 782_000, at('2027-01-10'));
    await s.close('2027-02-01');
    expect((await s.statements(kata))[0]).toMatchObject({ net: 782_000 });
    expect((await s.statements(kata))[0]!.withholding).toBeUndefined();
    // The partner adds their company tax details after close.
    clock = at('2027-02-02');
    await s.profile(kata, { payee: 'company', legalName: 'Kata Co., Ltd.', taxId: COMPANY_ID, address: '1 Beach Road' });
    const anna = await s.portal(kata, 'anna');
    const figures = (row: { gross: number; net: number; withholding: { amount: number } | null }) => [row.gross, row.withholding?.amount ?? null, row.net];
    const admin = async () => figures((await s.run()).run!.rows[0]!);
    const partner = async () => figures((await anna.query(api.marketing.statements.portalStatements, {})).statements[0]!);
    expect(await admin()).toEqual([782_000, 23_460, 758_540]);
    expect(await partner()).toEqual(await admin());
    await s.recheck();
    expect((await s.statements(kata))[0]).toMatchObject({ net: 758_540, withholding: { payee: 'company', amount: 23_460 } });
    expect(await partner()).toEqual(await admin());
  });
});

describe('statement history', () => {
  it('is for marketing roles, in full only for payouts roles; it never holds a tax ID or account number', async () => {
    const s = await setup();
    await s.resortTax();
    const kata = await s.partner('kata');
    const noi = await s.partner('noi');
    const rejected = await s.line(kata, 100_000, at('2027-01-10'));
    await s.line(noi, 200_000, at('2027-01-11'));
    await s.close('2027-02-01');
    // A reject after close: Check again changes kata's total, and Mark paid carries it; noi is paid.
    clock = at('2027-02-02');
    await s.settle(rejected, kata, 0, 'rejected', { stage: 'void', state: 'rejected', expected: 0 });
    clock = at('2027-02-03');
    await s.recheck();
    const noiRow = (await s.run()).run!.rows.find(row => row.name === 'Partner noi')!;
    expect(await s.markPaid(s.owner, undefined, { [noiRow.statementId]: 'KB-2702-0412' })).toMatchObject({ statements: 1, carried: 1 });

    const history = async (who: typeof s.owner) =>
      (await who.query(api.settings.recordHistory.list, { entityType: 'affiliateStatement', paginationOpts: { numItems: 20, cursor: null } })).page;
    // A desk manager has operations access but no marketing grant: refused.
    await s.t.run(async ctx => {
      const branchId = await seedTestBranch(ctx);
      await ctx.db.insert('staffGrants', { email: 'desk@example.com', tokenIdentifier: 'issuer|desk', role: 'manager', branchIds: [branchId], createdAt: 1, updatedAt: 1, updatedByEmail: 'system:test' });
    });
    const desk = s.t.withIdentity({ emailVerified: true, email: 'desk@example.com', tokenIdentifier: 'issuer|desk' });
    expect(await reasonOf(history(desk))).toBe('not_authorized');

    // Finance sees who, why and the transfer reference.
    const full = await history(await s.staff('finance'));
    const row = (kind: string) => full.find(entry => entry.kind === kind)!;
    expect(full.map(entry => entry.kind).sort()).toEqual(['carried', 'closed', 'closed', 'paid', 'rechecked']);
    expect(row('rechecked')).toMatchObject({ actor: 'owner@example.com', reason: 'Checked again after a sale changed', after: { gross: 0, net: 0 } });
    expect(row('carried')).toMatchObject({ actor: 'owner@example.com', after: { status: 'carried', gross: 0, carriedTo: '2027-02-28' } });
    expect(row('paid')).toMatchObject({ actor: 'owner@example.com', after: { status: 'paid', net: 200_000, transferRef: 'KB-2702-0412' } });

    // Marketing roles without payouts, the manager included, see what changed but not who, why or the transfer reference.
    for (const role of ['marketer', 'manager'] as const) {
      const redacted = await history(await s.staff(role));
      expect(redacted.map(entry => [entry.kind, entry.actor, entry.reason]).sort(), role).toEqual([
        ['carried', 'Staff', undefined], ['closed', 'Staff', undefined], ['closed', 'Staff', undefined], ['paid', 'Staff', undefined], ['rechecked', 'Staff', undefined],
      ]);
      expect(redacted.find(entry => entry.kind === 'paid')!.after, role).toEqual({ status: 'paid', paidOn: '2027-02-03', net: 200_000, withheld: 0, certificateNo: null, lateLines: 0 });
      expect(JSON.stringify(redacted), role).not.toMatch(/KB-2702-0412|owner@example\.com|finance@example\.com|Checked again/);
    }
    // Paid statements freeze the full tax ID and account for the print view; history never copies them.
    expect(JSON.stringify(full)).not.toMatch(new RegExp(`${COMPANY_ID}|812345678`));
  });
});
