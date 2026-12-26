// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { addDays } from '../shared/dates';
import { HEALTH_CONSENT_VERSION } from '../shared/healthConsent';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { startCheck, visitGate } from './private/gate';

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

let keys = 0;
const key = () => `key-${++keys}`;
const vitals = [{ key: 'sys', label: 'x', value: 131, unit: 'x' }, { key: 'dia', label: 'x', value: 84, unit: 'x' }];

async function setup() {
  const world = await visitWorld(modules);
  const appointmentId = await world.appointment({ customerId: world.customerId });
  const doctor = await world.person('doctor', ['care', 'note', 'healthSee', 'healthAdd']);
  const { customerId } = world;
  const agree = async (who = doctor, more: { customerId?: Id<'customers'> } = {}) => who.mutation(api.visits.health.consent, {
    customerId: more.customerId ?? customerId, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', operationKey: key(),
    seen: (await who.query(api.visits.health.status, { customerId: more.customerId ?? customerId })).consent?.id ?? null,
  });
  const withdraw = (who = doctor) => who.mutation(api.visits.health.consent, {
    customerId, state: 'withdrawn', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', operationKey: key(),
  });
  const save = (who = doctor, more: Partial<typeof api.visits.health.saveResult._args> = {}) => who.mutation(api.visits.health.saveResult, {
    customerId, kind: 'vitals', date: TODAY, values: vitals, source: 'typed', operationKey: key(), ...more,
  });
  /** What a review form would hold if it opened now. */
  const seen = async (who = doctor) => {
    const now = await who.query(api.visits.health.standing, { customerId });
    return { reviewId: now.reviewId, rules: now.rules.map(({ id, revision }) => ({ id, revision })) };
  };
  const review = async (massageRule: 'any' | 'gentle' | 'hold', who = doctor, more: Partial<typeof api.visits.health.saveReview._args> = {}) => who.mutation(api.visits.health.saveReview, {
    customerId, summary: 'Invented summary words', nextCheckMonths: 3, massageRule, operationKey: key(), seen: more.seen ?? await seen(who), ...more,
  });
  const read = async (who = doctor) => {
    await who.mutation(api.visits.health.open, { customerId });
    return who.query(api.visits.health.results, { customerId, limit: 50 });
  };
  const warnings = (who = doctor) => who.query(api.visits.warnings.list, { customerId });
  return { ...world, appointmentId, doctor, agree, withdraw, save, seen, review, read, warnings };
}

describe('nothing is saved without the switch and a valid agreement', () => {
  it('refuses every write before the customer agreed', async () => {
    const world = await setup();
    await expect(world.save()).rejects.toThrow('agreement');
    await expect(world.review('hold')).rejects.toThrow('agreement');
    await expect(world.doctor.mutation(api.visits.health.setGoal, { customerId: world.customerId, metric: 'weight', target: 75, unit: 'kg', operationKey: key() })).rejects.toThrow('agreement');
    await expect(world.doctor.mutation(api.visits.health.share, { customerId: world.customerId, what: { resultIds: [] }, language: 'en', days: 1, operationKey: key() })).rejects.toThrow('agreement');
    await expect(world.doctor.mutation(api.visits.warnings.open, { customerId: world.customerId, text: 'Words', sensitivity: 'health', operationKey: key() })).rejects.toThrow('agreement');
    for (const table of ['healthResults', 'healthReviews', 'healthGoals', 'resultLinks', 'customerWarnings'] as const) {
      expect(await world.t.run(ctx => ctx.db.query(table).take(1))).toEqual([]);
    }
  });

  it('with health records off: no agreeing, no saving, no reading, but withdrawing works', async () => {
    const world = await setup();
    await world.agree();
    await world.save();
    vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
    await expect(world.save()).rejects.toThrow('switched off');
    await expect(world.read()).rejects.toThrow('switched off');
    await expect(world.agree()).rejects.toThrow('switched off');
    expect(await world.doctor.query(api.visits.health.status, { customerId: world.customerId })).toMatchObject({ on: false, consent: { state: 'agreed' } });
    await world.withdraw();
    expect(await world.doctor.query(api.visits.health.status, { customerId: world.customerId })).toMatchObject({ consent: { state: 'withdrawn' } });
  });

  it('refuses an old wording and a signature that isn’t this customer’s', async () => {
    const world = await setup();
    const args = { customerId: world.customerId, state: 'agreed' as const, language: 'th' as const };
    await expect(world.doctor.mutation(api.visits.health.consent, { ...args, wordingVersion: 'old', how: 'said_in_person', operationKey: key() })).rejects.toThrow('wording changed');
    await expect(world.doctor.mutation(api.visits.health.consent, { ...args, wordingVersion: HEALTH_CONSENT_VERSION, how: 'signed', seen: null, operationKey: key() })).rejects.toThrow('signature');
  });

  it('records agreeing once, and a double tap once', async () => {
    const world = await setup();
    await world.agree();
    await world.agree();
    const resultKey = key();
    const first = await world.save(world.doctor, { operationKey: resultKey });
    expect(await world.save(world.doctor, { operationKey: resultKey })).toEqual(first);
    expect(await world.t.run(ctx => ctx.db.query('healthConsents').take(5))).toHaveLength(1);
    expect(await world.t.run(ctx => ctx.db.query('healthResults').take(5))).toHaveLength(1);
  });
});

describe('results', () => {
  it('keeps the label and unit of its own boxes, and refuses mistyped numbers without repeating them', async () => {
    const world = await setup();
    await world.agree();
    await world.save();
    expect((await world.read()).results[0].values).toEqual([
      { key: 'sys', label: 'Blood pressure, upper', value: 131, unit: 'mmHg' }, { key: 'dia', label: 'Blood pressure, lower', value: 84, unit: 'mmHg' },
    ]);
    for (const values of [[{ ...vitals[0], value: 1310 }, vitals[1]], [vitals[0]], [{ ...vitals[0], value: 80 }, vitals[1]], [{ key: 'weight', label: 'x', value: 70, unit: 'kg' }], []]) {
      const error = await world.save(world.doctor, { values }).then(() => null, failure => String(failure));
      expect(error).not.toBeNull();
      expect(error).not.toContain('1310');
    }
    await expect(world.save(world.doctor, { date: addDays(TODAY, 1) })).rejects.toThrow('today or an earlier');
  });

  it('corrects with a new row and keeps the old one', async () => {
    const world = await setup();
    await world.agree();
    const { resultId } = await world.save();
    await world.save(world.doctor, { values: [{ ...vitals[0], value: 128 }, vitals[1]], replaces: resultId });
    const { results } = await world.read();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ replaces: resultId });
    expect(await world.t.run(ctx => ctx.db.query('healthResults').take(5))).toHaveLength(2);
    await expect(world.save(world.doctor, { replaces: resultId })).rejects.toThrow('already corrected');
  });

  it('lets someone who only adds add, and never read an older result', async () => {
    const world = await setup();
    const adder = await world.person('adder', ['healthAdd']);
    await world.agree(adder);
    await world.save(adder);
    await expect(world.read(adder)).rejects.toThrow('Not authorized');
    await expect(adder.query(api.visits.health.results, { customerId: world.customerId, limit: 5 })).rejects.toThrow('Not authorized');
    await expect(adder.mutation(api.visits.health.share, { customerId: world.customerId, what: { resultIds: [] }, language: 'en', days: 1, operationKey: key() })).rejects.toThrow('Not authorized');
  });

  it('refuses a visit that isn’t this customer’s, and saves the visit’s record when there is one', async () => {
    const world = await setup();
    await world.agree();
    const other = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    const theirs = `a_${await world.appointment({ customerId: other })}`;
    await expect(world.save(world.doctor, { visit: theirs })).rejects.toThrow('isn’t this customer’s');
    await expect(world.review('gentle', world.doctor, { visit: theirs })).rejects.toThrow('isn’t this customer’s');
    await expect(world.save(world.doctor, { visit: `a_${await world.appointment()}` })).rejects.toThrow('isn’t this customer’s');
    await expect(world.save(world.doctor, { visit: `a_${await world.appointment({ customerId: world.customerId, status: 'cancelled' })}`, booking: world.massageToday })).rejects.toThrow('cancelled');
    await world.save(world.doctor, { visit: `a_${world.appointmentId}`, booking: world.massageToday });
    expect(await world.t.run(ctx => ctx.db.query('healthResults').take(5))).toHaveLength(1);
  });

  it('reads and writes nothing for a customer who isn’t here today', async () => {
    const world = await setup();
    const away = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await expect(world.agree(world.doctor, { customerId: away })).rejects.toThrow('isn\'t open to you');
    await expect(world.doctor.mutation(api.visits.health.open, { customerId: away })).rejects.toThrow('isn\'t open to you');
  });

  it('answers at most what was asked for, and says there is more', async () => {
    const world = await setup();
    await world.agree();
    for (let n = 1; n <= 4; n++) await world.save(world.doctor, { date: addDays(TODAY, -n) });
    await world.doctor.mutation(api.visits.health.open, { customerId: world.customerId });
    const answer = await world.doctor.query(api.visits.health.results, { customerId: world.customerId, limit: 2 });
    expect(answer.results.map(row => row.date)).toEqual([addDays(TODAY, -1), addDays(TODAY, -2)]);
    expect(answer.more).toBe(true);
    // Opening them can answer with the same at once.
    expect(await world.doctor.mutation(api.visits.health.open, { customerId: world.customerId, limit: 2 })).toEqual(answer);
    expect(await world.doctor.mutation(api.visits.health.open, { customerId: world.customerId })).toBeNull();
    await world.withdraw();
    expect(await world.doctor.mutation(api.visits.health.open, { customerId: world.customerId, limit: 2 })).toMatchObject({ results: [], goals: [], links: [], review: null });
    await expect((await world.person('care-only', ['care'])).mutation(api.visits.health.open, { customerId: world.customerId, limit: 2 })).rejects.toThrow('Not authorized');
  });

  it('keeps one goal per number, and ends it', async () => {
    const world = await setup();
    await world.agree();
    const goal = (target: number | null) => world.doctor.mutation(api.visits.health.setGoal, { customerId: world.customerId, metric: 'weight', target, unit: 'x', operationKey: key() });
    await goal(78);
    vi.setSystemTime(NOON + 1000);
    await goal(75);
    expect((await world.read()).goals).toMatchObject([{ metric: 'weight', target: 75, unit: 'kg' }]);
    vi.setSystemTime(NOON + 2000);
    await goal(null);
    expect((await world.read()).goals).toEqual([]);
    await expect(goal(5000)).rejects.toThrow('from 25 to 300');
  });
});

describe('the doctor’s review', () => {
  it('“not yet” stops a treatment from starting; “gentle only” does not stop it and is what massage reads', async () => {
    const world = await setup();
    await world.agree();
    const check = async () => world.t.run(async ctx => visitGate(ctx, (await ctx.db.get(world.appointmentId))!, 'in_service', { accepted: ['massageq', 'massagec'] }));
    const rules = () => world.owner.query(api.visits.warnings.rules, { customerId: world.customerId });
    const held = await world.review('hold');
    expect(held.warningId).not.toBeNull();
    expect(await check()).toMatchObject({ kind: 'blocked', code: 'doctor_hold', message: 'Ask the doctor before treatment.' });
    expect(await rules()).toEqual({ hold: true, gentle: false });

    await world.review('gentle');
    expect(await check()).toEqual({ kind: 'open' });
    expect(await rules()).toEqual({ hold: false, gentle: true });
    expect((await world.warnings()).warnings).toMatchObject([{ text: 'Gentle pressure only', rule: 'gentle', source: 'review', detail: null }]);

    await world.review('any');
    expect(await rules()).toEqual({ hold: false, gentle: false });
    expect((await world.warnings()).warnings).toEqual([]);
    // Closed rows stay.
    expect(await world.t.run(ctx => ctx.db.query('customerWarnings').take(5))).toHaveLength(2);
    expect(await world.t.run(async ctx => (await startCheck(ctx, (await ctx.db.get(world.appointmentId))!)).held)).toBe(false);
  });

  it('never closes a warning written by hand, and runs out on its last day', async () => {
    const world = await setup();
    await world.agree();
    await world.doctor.mutation(api.visits.warnings.open, { customerId: world.customerId, text: 'Invented hand rule', sensitivity: 'care', rule: 'hold', operationKey: key() });
    await world.review('gentle', world.doctor, { until: addDays(TODAY, 2) });
    await world.review('any');
    expect((await world.warnings()).warnings).toMatchObject([{ text: 'Ask the doctor before treatment', rule: 'hold', source: 'manual' }]);
    await expect(world.review('hold', world.doctor, { until: addDays(TODAY, -1) })).rejects.toThrow('today or a later');
  });

  it('corrects only the newest review', async () => {
    const world = await setup();
    await world.agree();
    const first = await world.review('hold');
    await world.review('gentle', world.doctor, { replaces: first.reviewId });
    await expect(world.review('any', world.doctor, { replaces: first.reviewId })).rejects.toThrow('newer review');
  });
});

describe('warnings by hand', () => {
  it('needs healthAdd for a rule, and to remove one', async () => {
    const world = await setup();
    const noter = await world.person('noter', ['care', 'note']);
    const open = (who: typeof noter, rule?: 'gentle') => who.mutation(api.visits.warnings.open, { customerId: world.customerId, text: rule ? '' : 'Invented words', sensitivity: 'care', ...(rule ? { rule } : {}), operationKey: key() });
    await expect(open(noter, 'gentle')).rejects.toThrow('Not authorized');
    await open(world.doctor, 'gentle');
    const [warning] = (await noter.query(api.visits.warnings.list, { customerId: world.customerId })).warnings;
    expect(warning.canClose).toBe(false);
    await expect(noter.mutation(api.visits.warnings.close, { warningId: warning.id, expectedRevision: 1 })).rejects.toThrow('Not authorized');
    await expect(world.doctor.mutation(api.visits.warnings.close, { warningId: warning.id, expectedRevision: 0 })).rejects.toThrow('Someone else');
    await world.doctor.mutation(api.visits.warnings.close, { warningId: warning.id, expectedRevision: 1 });
    expect((await world.warnings()).warnings).toEqual([]);
    expect(await world.t.run(ctx => ctx.db.query('customerWarnings').take(5))).toMatchObject([{ open: false, closed: { by: 'doctor@example.com' } }]);
  });

  it('shows the words of a health answer only to healthSee who opened the results today', async () => {
    const world = await setup();
    await world.agree();
    await world.doctor.mutation(api.visits.warnings.open, { customerId: world.customerId, text: 'Invented label', detail: 'Invented answer words', sensitivity: 'health', operationKey: key() });
    const carer = await world.person('carer', ['care']);
    expect((await world.warnings(carer)).warnings).toMatchObject([{ text: 'Invented label', detail: null }]);
    expect((await world.warnings()).warnings).toMatchObject([{ detail: null }]);
    await world.doctor.mutation(api.visits.health.open, { customerId: world.customerId });
    expect((await world.warnings()).warnings).toMatchObject([{ detail: 'Invented answer words' }]);
  });
});

describe('withdrawal works at once', () => {
  it('closes reading and adding, stops links for good, and leaves a plain doctor’s rule', async () => {
    const world = await setup();
    await world.agree();
    const { resultId } = await world.save();
    await world.review('gentle');
    const link = await world.doctor.mutation(api.visits.health.share, { customerId: world.customerId, what: { resultIds: [resultId] }, language: 'en', days: 7, operationKey: key() });
    expect(await world.t.query(api.visits.resultPage.byToken, { token: link.secret })).toMatchObject({ state: 'results' });

    vi.setSystemTime(NOON + 1000);
    await world.withdraw();
    expect(await world.read()).toMatchObject({ consent: { state: 'withdrawn' }, results: [], review: null, goals: [], links: [] });
    await expect(world.save()).rejects.toThrow('agreement');
    await expect(world.review('any')).rejects.toThrow('agreement');
    expect(await world.t.query(api.visits.resultPage.byToken, { token: link.secret })).toEqual({ state: 'unavailable' });
    expect(await world.t.run(ctx => ctx.db.query('resultLinks').take(5))).toMatchObject([{ revokedAt: NOON + 1000 }]);
    expect((await world.warnings()).warnings).toMatchObject([{ text: 'Ask the doctor before treatment', detail: null, rule: 'gentle' }]);
    // The rule still runs until someone with healthAdd closes it.
    expect(await world.owner.query(api.visits.warnings.rules, { customerId: world.customerId })).toEqual({ hold: false, gentle: true });

    vi.setSystemTime(NOON + 2000);
    await world.agree();
    expect((await world.read()).results).toHaveLength(1);
    expect((await world.read()).links).toEqual([]);
    expect(await world.t.query(api.visits.resultPage.byToken, { token: link.secret })).toEqual({ state: 'unavailable' });
  });

  it('counts a withdrawal on a merged profile until the customer is asked again', async () => {
    const world = await setup();
    await world.agree();
    await world.t.run(async ctx => {
      const alias = await ctx.db.insert('customers', { name: 'Alias', createdBy: 'test', createdAt: 1, updatedAt: 1, mergedInto: world.customerId, mergedAt: NOON + 5000 });
      await ctx.db.insert('healthConsents', { customerId: alias, state: 'withdrawn', wordingVersion: '1', language: 'en', how: 'signed', operationKey: 'alias', by: 'x', at: NOON - 1000 });
    });
    await expect(world.save()).rejects.toThrow('agreement');
    vi.setSystemTime(NOON + 10_000);
    await world.agree();
    await world.save();
  });
});

describe('the customer’s results page', () => {
  async function shared() {
    const world = await setup();
    await world.agree();
    const { resultId } = await world.save();
    const { reviewId } = await world.review('any');
    const make = (days = 7) => world.doctor.mutation(api.visits.health.share, { customerId: world.customerId, what: { resultIds: [resultId], reviewId }, language: 'th', days, operationKey: key() });
    const open = (token: string) => world.t.query(api.visits.resultPage.byToken, { token });
    return { ...world, resultId, make, open };
  }

  it('keeps only the hash, shows what was shared and no name, and drops a number found wrong', async () => {
    const world = await shared();
    const link = await world.make();
    expect(JSON.stringify(await world.t.run(ctx => ctx.db.query('resultLinks').take(2)))).not.toContain(link.secret);
    await world.save(world.doctor, { values: [{ ...vitals[0], value: 127 }, vitals[1]], replaces: world.resultId });
    await world.save(world.doctor, { values: [{ key: 'pulse', label: 'x', value: 70, unit: 'x' }] });
    const page = await world.open(link.secret);
    expect(page).toMatchObject({ state: 'results', language: 'th', review: { summary: 'Invented summary words', nextCheckMonths: 3 } });
    if (page.state !== 'results') throw new Error('no page');
    // The corrected number was never listed to whoever shared it, and the old one is wrong.
    expect(page.results).toEqual([]);
    expect(JSON.stringify(page)).not.toMatch(/Example Customer|doctor@|081 000/);
    await world.t.mutation(api.visits.resultPage.markOpened, { token: link.secret });
    expect((await world.read()).links).toMatchObject([{ openedAt: NOON }]);
  });

  it('gives one answer for a wrong, stopped, run-out or switched-off link', async () => {
    const world = await shared();
    const link = await world.make(1);
    for (const token of ['', 'x'.repeat(43), `${link.secret}x`]) expect(await world.open(token)).toEqual({ state: 'unavailable' });
    vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
    expect(await world.open(link.secret)).toEqual({ state: 'unavailable' });
    vi.stubEnv('HEALTH_RECORDS_ENABLED', 'true');
    vi.setSystemTime(NOON + 86_400_000);
    expect(await world.open(link.secret)).toEqual({ state: 'unavailable' });
    vi.setSystemTime(NOON);
    await world.doctor.mutation(api.visits.health.stopShare, { linkId: link.linkId });
    expect(await world.open(link.secret)).toEqual({ state: 'unavailable' });
  });

  it('refuses another customer’s result, too many days and more than ten live links', async () => {
    const world = await shared();
    const other = await world.t.run(async ctx => {
      const customerId = await ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1 });
      const consentId = await ctx.db.insert('healthConsents', { customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', operationKey: 'o', by: 'x', at: 1 });
      return ctx.db.insert('healthResults', { customerId, kind: 'vitals', date: TODAY, values: [], source: 'typed', consentId, operationKey: 'o2', by: 'x', at: 1 });
    });
    await expect(world.doctor.mutation(api.visits.health.share, { customerId: world.customerId, what: { resultIds: [other] }, language: 'en', days: 1, operationKey: key() })).rejects.toThrow('wasn’t found');
    await expect(world.make(91)).rejects.toThrow('1 to 90');
    for (let n = 0; n < 10; n++) await world.make();
    await expect(world.make()).rejects.toThrow('Stop an older link');
  });
});

describe('a review says what it was based on', () => {
  const STALE = 'changed the doctor\'s rule';

  it('refuses a correction and a new review when a rule was set after the form opened', async () => {
    const world = await setup();
    await world.agree();
    const first = await world.review('any');
    const opened = await world.seen();
    const other = await world.person('other', ['care', 'note', 'healthSee', 'healthAdd']);
    await world.review('hold', other);
    await expect(world.review('any', world.doctor, { seen: opened, replaces: first.reviewId })).rejects.toThrow(STALE);
    await expect(world.review('any', world.doctor, { seen: opened })).rejects.toThrow(STALE);
    expect((await world.warnings()).warnings).toMatchObject([{ rule: 'hold' }]);
  });

  it('refuses when a hand-written rule was added, changed or removed meanwhile', async () => {
    const world = await setup();
    await world.agree();
    const before = await world.seen();
    const { warningId } = await world.doctor.mutation(api.visits.warnings.open, { customerId: world.customerId, text: '', sensitivity: 'care', rule: 'hold', operationKey: key() });
    await expect(world.review('any', world.doctor, { seen: before })).rejects.toThrow(STALE);
    const withRule = await world.seen();
    await world.doctor.mutation(api.visits.warnings.close, { warningId, expectedRevision: 1 });
    await expect(world.review('any', world.doctor, { seen: withRule })).rejects.toThrow(STALE);
  });
});

describe('a rule never carries its reason in a care text', () => {
  const REASON = 'Invented reason words';
  const set = async (world: Awaited<ReturnType<typeof setup>>, more: { text?: string; detail?: string }) => world.doctor.mutation(api.visits.warnings.open, {
    customerId: world.customerId, text: more.text ?? '', ...(more.detail ? { detail: more.detail } : {}), sensitivity: 'care', rule: 'hold', operationKey: key(),
  });

  it('takes only the plain rule without the switch and an agreement', async () => {
    const world = await setup();
    await expect(set(world, { text: REASON })).rejects.toThrow('agreement');
    await expect(set(world, { detail: REASON })).rejects.toThrow('agreement');
    vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
    await expect(set(world, { detail: REASON })).rejects.toThrow('switched off');
    await set(world, {});
    expect((await world.warnings()).warnings).toMatchObject([{ text: 'Ask the doctor before treatment', detail: null }]);
  });

  it('keeps the reason as health: not for care alone, gone after withdrawal', async () => {
    const world = await setup();
    await world.agree();
    await set(world, { text: REASON, detail: 'More invented words' });
    const carer = await world.person('carer', ['care']);
    expect(JSON.stringify(await world.warnings(carer))).not.toMatch(/invented/i);
    await world.doctor.mutation(api.visits.health.open, { customerId: world.customerId });
    expect((await world.warnings()).warnings).toMatchObject([{ text: 'Ask the doctor before treatment', detail: `${REASON}\nMore invented words` }]);
    await world.withdraw();
    expect(JSON.stringify(await world.warnings())).not.toMatch(/invented/i);
    expect(JSON.stringify(await world.warnings(carer))).not.toMatch(/invented/i);
  });
});

describe('stopping works on any day', () => {
  it('lets healthAdd at the branch withdraw and stop a link the day after, and read nothing by it', async () => {
    const world = await setup();
    await world.agree();
    const { resultId } = await world.save();
    const link = await world.doctor.mutation(api.visits.health.share, { customerId: world.customerId, what: { resultIds: [resultId] }, language: 'en', days: 7, operationKey: key() });
    vi.setSystemTime(NOON + 86_400_000);
    const nurse = await world.person('later', ['healthAdd']);
    const none = await world.person('viewer', ['care', 'note', 'healthSee']);
    await expect(none.mutation(api.visits.health.stopShare, { linkId: link.linkId })).rejects.toThrow('Not authorized');
    await nurse.mutation(api.visits.health.stopShare, { linkId: link.linkId });
    expect(await world.t.query(api.visits.resultPage.byToken, { token: link.secret })).toEqual({ state: 'unavailable' });
    await world.withdraw(nurse);
    await expect(world.agree(nurse)).rejects.toThrow('isn\'t open to you');
    await expect(nurse.query(api.visits.health.status, { customerId: world.customerId })).rejects.toThrow('isn\'t open to you');
  });
});

describe('closing a warning', () => {
  it('takes healthAdd for a doctor\u2019s rule and note for a care note, and no other', async () => {
    const world = await setup();
    const make = (rule?: 'hold') => world.doctor.mutation(api.visits.warnings.open, { customerId: world.customerId, text: rule ? '' : 'Invented care note', sensitivity: 'care', ...(rule ? { rule } : {}), operationKey: key() });
    const rule = await make('hold'), note = await make();
    const adder = await world.person('adder', ['care', 'healthAdd']), noter = await world.person('noter', ['care', 'note']);
    const rows = (await world.warnings(adder)).warnings;
    expect(rows.map(row => [row.rule, row.canClose]).sort()).toEqual([[null, false], ['hold', true]]);
    await expect(adder.mutation(api.visits.warnings.close, { warningId: note.warningId, expectedRevision: 1 })).rejects.toThrow('Not authorized');
    await expect(noter.mutation(api.visits.warnings.close, { warningId: rule.warningId, expectedRevision: 1 })).rejects.toThrow('Not authorized');
    await adder.mutation(api.visits.warnings.close, { warningId: rule.warningId, expectedRevision: 1 });
    await noter.mutation(api.visits.warnings.close, { warningId: note.warningId, expectedRevision: 1 });
  });
});

describe('correcting a review keeps its rule', () => {
  const openRules = async (world: Awaited<ReturnType<typeof setup>>) => (await world.warnings()).warnings.filter(row => row.rule);

  it('leaves the rule and its end date alone when only the words change', async () => {
    const world = await setup();
    await world.agree();
    const first = await world.review('hold', world.doctor, { until: addDays(TODAY, 3) });
    const before = await openRules(world);
    const second = await world.review('hold', world.doctor, { replaces: first.reviewId, until: addDays(TODAY, 3), summary: 'Invented words, typo fixed' });
    expect(await openRules(world)).toEqual(before);
    expect((await world.read()).review).toMatchObject({ id: second.reviewId, until: addDays(TODAY, 3), removed: null });
  });

  it('never reopens a rule removed by hand unless chosen', async () => {
    const world = await setup();
    await world.agree();
    const first = await world.review('hold');
    await world.doctor.mutation(api.visits.warnings.close, { warningId: first.warningId!, expectedRevision: 1 });
    expect((await world.read()).review).toMatchObject({ removed: { by: 'Staff' } });
    const second = await world.review('hold', world.doctor, { replaces: first.reviewId });
    expect(await openRules(world)).toEqual([]);
    await world.review('hold', world.doctor, { replaces: second.reviewId, reopen: true });
    expect(await openRules(world)).toMatchObject([{ rule: 'hold' }]);
  });
});

describe('the rules that run now', () => {
  it('lists every open one, whoever set it, also after withdrawal, with no words', async () => {
    const world = await setup();
    await world.agree();
    await world.review('gentle');
    await world.doctor.mutation(api.visits.warnings.open, { customerId: world.customerId, text: 'Invented reason', sensitivity: 'care', rule: 'hold', operationKey: key() });
    await world.withdraw();
    const now = await world.doctor.query(api.visits.health.standing, { customerId: world.customerId });
    expect(now.rules.map(row => [row.rule, row.source]).sort()).toEqual([['gentle', 'review'], ['hold', 'manual']]);
    expect(JSON.stringify(now)).not.toMatch(/invented/i);
    const carer = await world.person('carer', ['care']);
    await expect(carer.query(api.visits.health.standing, { customerId: world.customerId })).rejects.toThrow('Not authorized');
  });
});

describe('a link shares what was listed, and nothing later', () => {
  it('keeps to the results, review and goals chosen, and drops one found wrong', async () => {
    const world = await setup();
    await world.agree();
    const { resultId } = await world.save(world.doctor, { kind: 'scan', values: [{ key: 'weight', label: 'x', value: 80, unit: 'kg' }] });
    await world.doctor.mutation(api.visits.health.setGoal, { customerId: world.customerId, metric: 'weight', target: 75, unit: 'kg', operationKey: key() });
    const [goal] = (await world.read()).goals;
    const vital = await world.save();
    const link = await world.doctor.mutation(api.visits.health.share, { customerId: world.customerId, what: { resultIds: [resultId, vital.resultId], goalIds: [goal.id] }, language: 'en', days: 7, operationKey: key() });
    vi.setSystemTime(NOON + 1000);
    await world.doctor.mutation(api.visits.health.setGoal, { customerId: world.customerId, metric: 'weight', target: 70, unit: 'kg', operationKey: key() });
    await world.save(world.doctor, { kind: 'scan', values: [{ key: 'weight', label: 'x', value: 79, unit: 'kg' }] });
    const page = () => world.t.query(api.visits.resultPage.byToken, { token: link.secret });
    const first = await page();
    if (first.state !== 'results') throw new Error('no page');
    expect(first.goals).toEqual([{ metric: 'weight', target: 75, unit: 'kg' }]);
    expect(first.results).toHaveLength(2);
    await world.save(world.doctor, { values: [{ ...vitals[0], value: 120 }, vitals[1]], replaces: vital.resultId });
    const second = await page();
    if (second.state !== 'results') throw new Error('no page');
    expect(second.results.map(row => row.kind)).toEqual(['scan']);
  });
});
