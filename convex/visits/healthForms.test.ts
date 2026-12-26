// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { HEALTH_CONSENT_VERSION } from '../shared/healthConsent';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { visitGate } from './private/gate';

/** Where health records (visits/health, visits/warnings) and filled-in forms (visits/answers) meet. */

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

// Invented bytes: the smallest whole picture and PDF the upload checker accepts.
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
const JPEG = new Uint8Array([0xff, 0xd8, ...segment(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]), ...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 0xff, 0, 3, 0xff, 0xd9]);
const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n');

type World = Awaited<ReturnType<typeof visitWorld>>;
/** Sends a file the way the page does: a ticket, then the bytes to /customer-file. */
async function upload(world: World, kind: 'lab' | 'scan' | 'signature', file: Uint8Array = JPEG, customerId = world.customerId) {
  const { ticket } = await world.owner.mutation(api.visits.files.beginUpload, { customerId, takenAt: Date.now(), purpose: { kind, area: 'health', sensitivity: 'plain' } });
  const thumb = file === PDF ? new Uint8Array() : JPEG;
  const response = await world.owner.fetch('/customer-file', { method: 'POST', headers: { 'x-upload-ticket': ticket, 'x-file-size': String(file.length) }, body: new Uint8Array([...file, ...thumb]) });
  expect(response.status).toBe(200);
  return (await response.json() as { fileId: Id<'customerFiles'> }).fileId;
}
const listed = async (world: World) => (await world.owner.mutation(api.visits.files.open, { customerId: world.customerId }), await world.owner.query(api.visits.files.list, { customerId: world.customerId, bin: false, order: 'newest', paginationOpts: { numItems: 50, cursor: null } })).page;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const TITLE = 'Surgery or pregnancy';
const DETAIL = 'Invented knee words';
const REASON = 'Invented summary words';

async function setup() {
  const world = await visitWorld(modules);
  const { customerId, owner } = world;
  const appointmentId = await world.appointment({ customerId });
  const visit = `a_${appointmentId}`;
  const seenConsent = async () => (await owner.query(api.visits.health.status, { customerId })).consent?.id ?? null;
  const consent = async (state: 'agreed' | 'withdrawn') => owner.mutation(api.visits.health.consent, {
    customerId, state, wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', seen: await seenConsent(), operationKey: `consent-${state}`,
  });
  let answered = 0;
  const answer = async (more: { pressure?: string; care?: boolean; revision?: number } = {}) => owner.mutation(api.visits.answers.save, {
    visit, seen: { customerId, booking: world.massageToday, revision: more.revision ?? 0 }, formKey: 'massageq', version: 1, language: 'en', carried: [], confirmed: [],
    answers: { pressure: more.pressure ?? 'Gentle', scent: 'Unscented', new: false, care: more.care ?? false },
    details: more.care ? { care: DETAIL } : {}, seenAnswer: await world.newestAnswer(visit, 'massageq'), operationKey: `answer-${++answered}`,
  });
  const review = async (massageRule: 'gentle' | 'hold', on?: string) => {
    const now = await owner.query(api.visits.health.standing, { customerId });
    return owner.mutation(api.visits.health.saveReview, {
      customerId, ...(on ? { visit: on, booking: await world.shown(on) } : {}), summary: REASON, nextCheckMonths: null, massageRule, operationKey: `review-${massageRule}`,
      seen: { reviewId: now.reviewId, rules: now.rules.map(({ id, revision }) => ({ id, revision })) },
    });
  };
  const openHealth = () => owner.mutation(api.visits.health.open, { customerId });
  const warnings = (who = owner) => who.query(api.visits.warnings.list, { customerId });
  /** Every read that can carry what an answer or a doctor said, as one person gets it. */
  const readAll = async (who: typeof owner) => {
    const [list, rules, form, last, compare, results, standing] = await Promise.all([
      warnings(who), who.query(api.visits.warnings.rules, { customerId }), who.query(api.visits.answers.prepare, { visit, formKey: 'massageq' }),
      who.query(api.visits.answers.last, { customerId, formKey: 'massageq' }), who.query(api.visits.answers.compare, { customerId, formKey: 'massageq', limit: 10 }),
      who.query(api.visits.health.results, { customerId, limit: 20 }), who.query(api.visits.health.standing, { customerId }),
    ]);
    return { list, rules, form, last, compare, results, standing };
  };
  return { ...world, appointmentId, visit, consent, seenConsent, answer, review, openHealth, warnings, readAll };
}

describe('consent withdrawn', { timeout: 20_000 }, () => {
  it('leaves nothing health-related to read, by anyone, and keeps the plain doctor rule', async () => {
    const world = await setup();
    const care = await world.person('care', ['care', 'healthSee', 'healthAdd', 'forms', 'note', 'treat']);
    await world.consent('agreed');
    await world.answer({ care: true });
    await world.review('hold');
    await world.openHealth();
    await care.mutation(api.visits.health.open, { customerId: world.customerId });
    const lab = await upload(world, 'lab', PDF);
    const scan = await upload(world, 'scan');
    const drawing = await world.owner.mutation(api.visits.files.mark, { fileId: scan, expectedRevision: 1, marks: [{ tool: 'line', color: '#ff0000', points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.5 }] }] });
    const papers = [lab, scan, drawing.fileId];
    const view = async (who: typeof world.owner, id: string) => Promise.all(['full', 'thumb'].map(async size => (await who.fetch(`/customer-file?id=${id}&size=${size}`, { method: 'GET' })).status));
    expect((await listed(world)).map(file => file.id).sort()).toEqual([...papers].sort());
    for (const id of [scan, drawing.fileId]) expect(await view(world.owner, id)).toEqual([200, 200]);

    const before = await world.readAll(world.owner);
    expect(before.list.warnings.map(row => row.text).sort()).toEqual(['Ask the doctor before treatment', TITLE]);
    expect(before.list.warnings.find(row => row.text === TITLE)!.detail).toBe(DETAIL);
    expect(before.form.warnings).toEqual([{ questionKey: 'care', text: TITLE }]);
    expect(before.last!.answers).toMatchObject({ care: true });
    expect(before.results.review!.summary).toBe(REASON);

    await world.consent('withdrawn');
    for (const who of [world.owner, care]) {
      const after = await world.readAll(who);
      // The form's own questions name what they ask about; that is Settings, not this customer's record.
      const sent = JSON.stringify(after, (name, value) => name === 'questions' ? undefined : value);
      for (const word of [TITLE, DETAIL, REASON]) expect(sent).not.toContain(word);
      for (const answers of [after.last!, ...after.compare.answers]) {
        expect(answers.answers).not.toHaveProperty('care');
        expect(answers.answers).not.toHaveProperty('new');
      }
      expect(after.form.warnings).toEqual([]);
      expect(after.results).toMatchObject({ results: [], review: null, goals: [], links: [] });
      expect(after.list.warnings.map(row => [row.text, row.detail]).sort()).toEqual([['Ask the customer before treatment', null], ['Ask the doctor before treatment', null]]);
      expect(after.rules.hold).toBe(true);
      for (const id of papers) expect(await view(who, id)).toEqual([404, 404]);
    }
    expect(await listed(world)).toEqual([]);
    for (const fileId of papers) {
      await expect(world.owner.mutation(api.visits.files.mark, { fileId, expectedRevision: 1, marks: [] })).rejects.toThrow('isn\'t open to you');
      await expect(world.owner.mutation(api.visits.files.correct, { fileId, expectedRevision: 1, takenAt: Date.now(), reason: 'x' })).rejects.toThrow('isn\'t open to you');
      expect(await world.owner.query(api.visits.files.openedBy, { fileId }).catch(() => 'refused')).toBe('refused');
    }
    const appointment = (await world.t.run(ctx => ctx.db.get(world.appointmentId)))!;
    expect(await world.t.run(ctx => visitGate(ctx, appointment, 'in_service'))).toMatchObject({ code: 'doctor_hold', message: 'Ask the doctor before treatment.' });
  });

  it('says as little while health records are switched off', async () => {
    const world = await setup();
    await world.consent('agreed');
    await world.answer({ care: true });
    vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
    expect((await world.owner.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' })).warnings).toEqual([]);
    expect((await world.warnings()).warnings.map(row => [row.text, row.detail])).toEqual([['Ask the customer before treatment', null]]);
  });

  it('shows a form warning\'s words to `care`, what was typed only with `healthSee`, and keeps one copy', async () => {
    const world = await setup();
    const care = await world.person('care', ['care']);
    await world.consent('agreed');
    const first = await world.answer({ care: true });
    await world.answer({ care: true, revision: first.visitRevision });
    expect((await world.warnings(care)).warnings.map(row => [row.text, row.detail, row.source])).toEqual([[TITLE, null, 'form']]);
  });
});

describe('a doctor\'s rule reaches the massage form', () => {
  it.each(['gentle', 'hold'] as const)('%s: only Gentle can be saved, and the form gives no reason', async rule => {
    const world = await setup();
    await world.consent('agreed');
    await world.review(rule);
    const form = await world.owner.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' });
    expect(form.gentle).toBe(true);
    expect(JSON.stringify(form)).not.toContain(REASON);
    await expect(world.answer({ pressure: 'Firm' })).rejects.toThrow('Gentle only today.');
    await world.answer({ pressure: 'Gentle' });
  });
});

describe('the health card forms', () => {
  const check = async () => {
    const world = await setup();
    const appointmentId = await world.appointment({ customerId: world.customerId, serviceId: world.check });
    const visit = `a_${appointmentId}`;
    const done = async () => (await world.t.run(ctx => ctx.db.query('visits').take(5))).flatMap(row => row.steps.map(step => step.id)).sort();
    const result = async (kind: 'vitals' | 'scan', date = TODAY, on: string | null = visit) => world.owner.mutation(api.visits.health.saveResult, {
      customerId: world.customerId, ...(on ? { visit: on, booking: await world.shown(on) } : {}), kind, date, source: 'typed', operationKey: `${kind}-${date}-${on ?? 'none'}`,
      values: kind === 'vitals' ? [{ key: 'sys', label: 'x', value: 131, unit: 'x' }, { key: 'dia', label: 'x', value: 84, unit: 'x' }] : [{ key: 'weight', label: 'x', value: 70, unit: 'x' }],
    });
    await world.consent('agreed');
    return { ...world, visit, done, result };
  };

  it.each(['review', 'vitals', 'bodyscan'])('%s is not filled in through answers:*', async formKey => {
    const world = await check();
    await expect(world.owner.query(api.visits.answers.prepare, { visit: world.visit, formKey })).rejects.toThrow('health card');
    await expect(world.owner.mutation(api.visits.answers.save, {
      visit: world.visit, seen: { customerId: world.customerId, booking: await world.shown(world.visit), revision: 0 }, formKey, version: 1, answers: {}, language: 'en', carried: [], confirmed: [], details: {}, operationKey: 'x',
    })).rejects.toThrow('health card');
    expect(await world.owner.query(api.visits.answers.compare, { customerId: world.customerId, formKey: 'vitals', limit: 5 })
      .catch(() => ({ answers: [] }))).toMatchObject({ answers: [] });
  });

  it('completes its step of the visit when saved from it, once', async () => {
    const world = await check();
    await world.result('vitals');
    expect(await world.done()).toEqual(['vitals']);
    await world.result('vitals');
    expect(await world.done()).toEqual(['vitals']);
    await world.result('scan');
    await world.review('gentle', world.visit);
    expect(await world.done()).toEqual(['review', 'scan', 'vitals']);
    const [record, ...rest] = await world.t.run(ctx => ctx.db.query('visits').take(5));
    expect(rest).toEqual([]);
    const rows = await world.t.run(async ctx => [...await ctx.db.query('healthResults').take(5), ...await ctx.db.query('healthReviews').take(5)]);
    expect(rows.map(row => row.visitId)).toEqual([record._id, record._id, record._id]);
  });

  it('completes nothing for an older printout, without a visit, or where the activity has no such step', async () => {
    const world = await check();
    await world.result('scan', '2026-08-01');
    await world.result('vitals', TODAY, null);
    await world.result('vitals', TODAY, `a_${await world.appointment({ customerId: world.customerId })}`);
    expect(await world.done()).toEqual([]);
  });
});

describe('health papers and signatures are files', { timeout: 20_000 }, () => {
  const lab = async () => {
    const world = await setup();
    await world.consent('agreed');
    await world.openHealth();
    const save = (fileId: Id<'customerFiles'> | undefined, operationKey: string, replaces?: Id<'healthResults'>, kind: 'lab' | 'scan' = 'lab') => world.owner.mutation(api.visits.health.saveResult, {
      customerId: world.customerId, kind, date: TODAY, source: kind === 'lab' ? 'lab_report' : 'typed', operationKey, ...(fileId ? { fileId } : {}), ...(replaces ? { replaces } : {}),
      values: [kind === 'lab' ? { key: '', label: 'Invented marker', value: 5, unit: 'mmol/L' } : { key: 'weight', label: 'x', value: 70, unit: 'x' }],
    });
    return { ...world, save };
  };

  it('a result takes only a paper of its own kind and customer that is not binned', async () => {
    const world = await lab();
    const other = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Other Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await world.appointment({ customerId: other });
    await world.owner.mutation(api.visits.health.consent, { customerId: other, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', seen: null, operationKey: 'other' });
    const binned = await upload(world, 'lab', PDF);
    await world.owner.mutation(api.visits.files.remove, { fileId: binned, expectedRevision: 1 });
    for (const [index, fileId] of [await upload(world, 'scan'), await upload(world, 'lab', PDF, other), binned].entries()) {
      await expect(world.save(fileId, `bad-${index}`)).rejects.toThrow('can’t be attached');
    }
  });

  it('keeps a used paper from the bin and from another type or person, says which record to correct, and frees it after the correction', async () => {
    const world = await lab();
    const fileId = await upload(world, 'lab', PDF);
    const { resultId } = await world.save(fileId, 'first');
    const used = `used by a health result (blood test of ${TODAY}). Correct that record first.`;
    await expect(world.owner.mutation(api.visits.files.remove, { fileId, expectedRevision: 1 })).rejects.toThrow(used);
    await expect(world.owner.mutation(api.visits.files.correct, { fileId, expectedRevision: 1, kind: 'document', reason: 'x' })).rejects.toThrow(used);
    // A corrected result that keeps the paper still holds it.
    const kept = await world.save(fileId, 'kept', resultId);
    await expect(world.owner.mutation(api.visits.files.remove, { fileId, expectedRevision: 1 })).rejects.toThrow(used);
    await world.save(undefined, 'let-go', kept.resultId);
    await world.owner.mutation(api.visits.files.remove, { fileId, expectedRevision: 1 });
    expect(await listed(world)).toEqual([]);
  });

  it('a consent takes a signature just uploaded and used nowhere else', async () => {
    const world = await setup();
    const agree = async (signatureFileId: Id<'customerFiles'>, operationKey: string) => world.owner.mutation(api.visits.health.consent, {
      customerId: world.customerId, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'signed', signatureFileId, seen: await world.seenConsent(), operationKey,
    });
    const stale = await upload(world, 'signature');
    vi.setSystemTime(Date.now() + 3_600_001);
    await expect(agree(stale, 'stale')).rejects.toThrow('Sign again');
    const fresh = await upload(world, 'signature');
    await agree(fresh, 'fresh');
    await agree(fresh, 'fresh');
    await world.consent('withdrawn');
    await expect(agree(fresh, 'again')).rejects.toThrow('Sign again');
    await expect(world.owner.mutation(api.visits.files.remove, { fileId: fresh, expectedRevision: 1 })).rejects.toThrow('isn\'t open to you');
    expect((await listed(world)).map(file => file.id).sort()).toEqual([stale, fresh].sort());
  });
});
