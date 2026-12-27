// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerPermission } from '../shared/customerPermissions';
import { PRESET_ACTIVITIES, PRESET_FORMS, type FormQuestion } from '../shared/visitActivities';
import { seedTestBranch } from '../testing/staff.test-support';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { readActivities, readFormVersion } from './private/settings';
import { visitGate } from './private/gate';

/** Settings (activities, forms) and filling a form in: visits/activities, visits/forms, visits/answers. */

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));
type World = Awaited<ReturnType<typeof visitWorld>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const healthOn = () => vi.stubEnv('HEALTH_RECORDS_ENABLED', 'true');
const agree = (world: World, state: 'agreed' | 'withdrawn' = 'agreed', at = NOON - 1000) => world.t.run(ctx => ctx.db.insert('healthConsents', {
  customerId: world.customerId, state, wordingVersion: '1', language: 'en', how: 'signed', operationKey: `c${at}`, by: 'x', at,
}));
const signature = (world: World, customerId = world.customerId) => world.t.run(async ctx => ctx.db.insert('customerFiles', {
  customerId, area: 'massage', kind: 'signature', sensitivity: 'plain', storageId: await ctx.storage.store(new Blob(['x'])),
  contentType: 'image/png', size: 1, takenAt: Date.now(), takenBy: 'x', uploadedAt: Date.now(), revision: 1,
}));

async function setup() {
  const world = await visitWorld(modules);
  const appointmentId = await world.appointment({ customerId: world.customerId });
  return { ...world, appointmentId, visit: `a_${appointmentId}` };
}
type Setup = Awaited<ReturnType<typeof setup>>;
let keys = 0;
type Fill = { visit?: string; revision?: number; formKey?: string; version?: number; answers?: Record<string, string | number | boolean>; details?: Record<string, string>; operationKey?: string; signatureFileId?: Id<'customerFiles'> };
const fill = async (world: Setup, client: Pick<World['owner'], 'mutation'>, more: Fill = {}) => client.mutation(api.visits.answers.save, {
  visit: more.visit ?? world.visit, seen: { customerId: world.customerId, booking: await world.shown(more.visit ?? world.visit), revision: more.revision ?? 0 }, formKey: more.formKey ?? 'massageq', version: more.version ?? 1,
  answers: more.answers ?? { pressure: 'Medium', scent: 'Coconut', new: false, care: false }, language: 'en', carried: [], confirmed: [], details: more.details ?? {},
  seenAnswer: await world.newestAnswer(more.visit ?? world.visit, more.formKey ?? 'massageq'), operationKey: more.operationKey ?? `op-${++keys}`, ...(more.signatureFileId ? { signatureFileId: more.signatureFileId } : {}),
});
const rows = (world: World) => world.t.run(async ctx => ({
  answers: await ctx.db.query('visitFormAnswers').take(20), warnings: await ctx.db.query('customerWarnings').take(20), visits: await ctx.db.query('visits').take(20),
}));

describe('answers: saving', () => {
  it('keeps the answers on the visit, ticks the form step and opens no warning for a No', async () => {
    const world = await setup();
    const result = await fill(world, world.owner);
    expect(result).toMatchObject({ kept: false, warningIds: [] });
    const { answers, visits } = await rows(world);
    // Health records are off: the plain answers stay, the two health questions only as "all clear".
    expect(answers[0]).toMatchObject({ answers: { pressure: 'Medium', scent: 'Coconut' }, outcome: 'clear', complete: true, date: TODAY, version: 1 });
    expect(visits[0]).toMatchObject({ revision: result.visitRevision, activityKey: 'massage' });
  });

  it('keeps health answers only while records are on and the customer agrees', async () => {
    const world = await setup();
    healthOn();
    const consentId = await agree(world);
    const result = await fill(world, world.owner, { answers: { pressure: 'Gentle', scent: 'Coconut', new: true, care: false }, details: { new: 'Left knee' } });
    expect(result.kept).toBe(true);
    const { answers, warnings } = await rows(world);
    expect(answers[0]).toMatchObject({ answers: { new: true }, consentId });
    expect(answers[0].outcome).toBeUndefined();
    expect(warnings).toEqual([expect.objectContaining({ text: 'New pain or injury', detail: 'Left knee', sensitivity: 'health', consentId, open: true, source: { kind: 'form', answerId: result.answerId, questionKey: 'new' } })]);
  });

  it('says only that care is needed when the answers may not be kept', async () => {
    const world = await setup();
    await agree(world);
    await fill(world, world.owner, { answers: { pressure: 'Gentle', scent: 'Coconut', new: true, care: true }, details: { new: 'Left knee', care: 'Pregnant' } });
    const { answers, warnings } = await rows(world);
    expect(answers[0].outcome).toBe('care');
    expect(warnings).toHaveLength(1);
    expect(JSON.stringify([answers, warnings])).not.toMatch(/knee|Pregnant|New pain/);
  });

  it('after consent is withdrawn nothing new about health is kept, and old health answers are not read', async () => {
    const world = await setup();
    healthOn();
    await agree(world);
    await fill(world, world.owner);
    await world.owner.mutation(api.visits.health.open, { customerId: world.customerId });
    expect((await world.owner.query(api.visits.answers.last, { customerId: world.customerId, formKey: 'massageq' }))!.answers).toHaveProperty('new');
    await agree(world, 'withdrawn', NOON - 10);
    const read = (await world.owner.query(api.visits.answers.last, { customerId: world.customerId, formKey: 'massageq' }))!;
    expect(read.answers).toEqual({ pressure: 'Medium', scent: 'Coconut' });
    expect(read.hidden.sort()).toEqual(['care', 'new']);
    expect((await fill(world, world.owner, { revision: 2 })).kept).toBe(false);
  });

  it('lands once when sent again', async () => {
    const world = await setup();
    const first = await fill(world, world.owner, { operationKey: 'same', answers: { pressure: 'Gentle', scent: 'Coconut', new: true, care: false }, details: { new: 'x' } });
    const again = await fill(world, world.owner, { operationKey: 'same', answers: { pressure: 'Gentle', scent: 'Coconut', new: true, care: false }, details: { new: 'x' } });
    expect(again).toEqual(first);
    expect((await rows(world)).answers).toHaveLength(1);
  });

  it('never lands on another person or on a changed form', async () => {
    const world = await setup();
    await expect(world.owner.mutation(api.visits.answers.save, {
      visit: world.visit, seen: { customerId: null, booking: world.massageToday, revision: 0 }, formKey: 'massageq', version: 1, answers: {}, language: 'en', carried: [], confirmed: [], details: {}, operationKey: 'o',
    })).rejects.toThrow('Someone else changed this visit');
    await expect(fill(world, world.owner, { version: 2 })).rejects.toThrow('This form was changed');
  });

  it('is saved however far a colleague moved the visit on meanwhile, since it only adds', async () => {
    const world = await setup();
    await expect(fill(world, world.owner, { revision: 3 })).resolves.toMatchObject({ visitRevision: expect.any(Number) });
  });

  it('is refused once the visit belongs to someone else, and nothing is saved for either', async () => {
    const world = await setup();
    const other = await world.t.run(async ctx => {
      const other = await ctx.db.insert('customers', { name: 'Other Example', createdBy: 'x', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(ctx.db.normalizeId('appointments', world.visit.slice(2))!, { attendeeId: other });
      return other;
    });
    expect(other).not.toBe(world.customerId);
    await expect(fill(world, world.owner)).rejects.toThrow("Someone else changed this visit");
    expect((await rows(world)).answers).toEqual([]);
  });

  it('refuses missing, impossible and unasked values without repeating them', async () => {
    const world = await setup();
    for (const answers of [{ pressure: 'Medium' }, { pressure: 'Hardest', scent: 'Coconut', new: false, care: false }, { pressure: 'Medium', scent: 'Coconut', new: false, care: false, secret: 'private words' }]) {
      await expect(fill(world, world.owner, { answers: answers as Record<string, string | boolean> })).rejects.not.toThrow('private words');
    }
    await expect(fill(world, world.owner, { answers: { pressure: 'Medium', scent: 'Coconut', new: true, care: false } })).rejects.toThrow('after each Yes');
    expect((await rows(world)).answers).toEqual([]);
  });

  it('asks for the form\'s own permission', async () => {
    const world = await setup();
    const without = await world.person('notes', ['note', 'care', 'book']);
    await expect(fill(world, without)).rejects.toThrow('Not authorized');
    const forms = await world.person('forms', ['forms']);
    await expect(fill(world, forms)).resolves.toBeDefined();
    await expect(fill(world, forms, { formKey: 'healthq', answers: {} })).rejects.toThrow('Not authorized');
  });

  it('takes the blood test consent like any consent, ticks its step and does not ask again', async () => {
    const world = await setup();
    const check = async () => world.appointment({ customerId: world.customerId, serviceId: world.check });
    const first = await check();
    expect(await world.owner.query(api.visits.answers.prepare, { visit: `a_${first}`, formKey: 'bloodc' })).toMatchObject({ name: 'Blood test consent', canFill: true });
    await fill(world, world.owner, { visit: `a_${first}`, formKey: 'bloodc', answers: {}, signatureFileId: await signature(world) });
    const { answers, visits } = await rows(world);
    expect(answers[0]).toMatchObject({ formKey: 'bloodc', complete: true });
    expect(visits[0].steps).toEqual([expect.objectContaining({ id: 'blood', state: 'done' })]);
    const next = await check();
    const gate = await world.t.run(async ctx => visitGate(ctx, (await ctx.db.get(next))!, 'in_service'));
    expect(JSON.stringify(gate)).not.toContain('Blood test consent');
  });

  it('takes one fresh signature of this customer, once', async () => {
    const world = await setup();
    const consent = { formKey: 'massagec', answers: {} };
    await expect(fill(world, world.owner, consent)).rejects.toThrow('Add the signature');
    const other = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Other', createdBy: 'x', createdAt: 1, updatedAt: 1 }));
    await expect(fill(world, world.owner, { ...consent, signatureFileId: await signature(world, other) })).rejects.toThrow('Sign again');
    const old = await signature(world);
    vi.setSystemTime(NOON + 2 * 3_600_000);
    await expect(fill(world, world.owner, { ...consent, signatureFileId: old })).rejects.toThrow('Sign again');
    const drawn = await signature(world);
    await fill(world, world.owner, { ...consent, signatureFileId: drawn });
    await expect(fill(world, world.owner, { ...consent, revision: 2, signatureFileId: drawn })).rejects.toThrow('Sign again');
  });
});

describe('answers: reading', () => {
  it('leaves out what the person may not see, and never sends it', async () => {
    const world = await setup();
    healthOn();
    await agree(world);
    await fill(world, world.owner, { answers: { pressure: 'Medium', scent: 'Coconut', new: true, care: false }, details: { new: 'Left knee' } });
    const desk = await world.person('desk', ['forms']);
    const read = (await desk.query(api.visits.answers.last, { customerId: world.customerId, formKey: 'massageq' }))!;
    expect(read.answers).toEqual({ pressure: 'Medium', scent: 'Coconut' });
    expect(read.hidden.sort()).toEqual(['care', 'new']);
    const money = await world.person('money', ['money']);
    // Nothing in it is theirs to read: not even that there are answers.
    expect(await money.query(api.visits.answers.last, { customerId: world.customerId, formKey: 'massageq' })).toBeNull();
    expect(await money.query(api.visits.answers.compare, { customerId: world.customerId, formKey: 'massageq', limit: 5 })).toEqual({ answers: [], more: false });
    const prepared = await desk.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' });
    expect(prepared).toMatchObject({ canFill: true, openHealth: false, gentle: false, date: TODAY });
    await expect(money.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' })).rejects.toThrow('Not authorized');
    expect(await (await world.person('treat', ['treat'])).query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' })).toMatchObject({ canFill: false, keepsHealth: null });
  });

  it('reads over merged profiles, newest first and bounded', async () => {
    const world = await setup();
    await fill(world, world.owner);
    const alias = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Alias', createdBy: 'x', createdAt: 1, updatedAt: 1, mergedInto: world.customerId }));
    await world.t.run(async ctx => {
      for (let i = 0; i < 60; i++) await ctx.db.insert('visitFormAnswers', {
        customerId: alias, formKey: 'massageq', version: 1, date: TODAY, complete: true, answers: { pressure: 'Gentle' }, language: 'en', operationKey: `m${i}`, by: 'x@example.com', at: 100 + i,
      });
    });
    const all = await world.owner.query(api.visits.answers.compare, { customerId: world.customerId, formKey: 'massageq', limit: 1000 });
    expect(all.answers).toHaveLength(50);
    expect(all.more).toBe(true);
    expect(all.answers[0].at).toBe(NOON);
  });
});

const question = (key: string, more: Partial<FormQuestion> = {}): FormQuestion => ({ key, label: `Question ${key}`, type: 'yesNo', sensitivity: 'plain', ...more });
async function formInput(world: Setup, key: string) {
  const form = (await world.owner.query(api.visits.forms.list, {})).find(item => item.key === key)!;
  const { key: _k, archived: _a, revision, saved: _s, version: _v, questions, locked: _l, ...fields } = form;
  void _k; void _a; void _s; void _v; void _l;
  return { fields, questions, revision };
}

describe('forms', () => {
  it('makes a new version for changed questions; answers keep theirs', async () => {
    const world = await setup();
    await fill(world, world.owner);
    const { fields, questions } = await formInput(world, 'massageq');
    const same = await world.owner.mutation(api.visits.forms.save, { key: 'massageq', expectedRevision: 0, form: fields, questions });
    expect(same.version).toBe(1);
    const next = await world.owner.mutation(api.visits.forms.save, { key: 'massageq', expectedRevision: 1, form: fields, questions: questions.slice(0, 2) });
    expect(next.version).toBe(2);
    expect((await world.t.run(ctx => readFormVersion(ctx, 'massageq', 1)))!.questions).toHaveLength(4);
    // The visit already begun keeps asking version 1.
    expect((await world.owner.query(api.visits.answers.prepare, { visit: world.visit, formKey: 'massageq' })).version).toBe(1);
  });

  it('never makes a built-in question less private, and never edits the chart forms\' questions', async () => {
    const world = await setup();
    const { fields, questions } = await formInput(world, 'massageq');
    await world.owner.mutation(api.visits.forms.save, { key: 'massageq', expectedRevision: 0, form: fields, questions: questions.map(item => ({ ...item, sensitivity: 'plain' as const })) });
    const saved = (await world.owner.query(api.visits.forms.list, {})).find(item => item.key === 'massageq')!;
    expect(saved.questions.map(item => item.sensitivity)).toEqual(['plain', 'plain', 'health', 'health']);
    const vitals = await formInput(world, 'vitals');
    await world.owner.mutation(api.visits.forms.save, { key: 'vitals', expectedRevision: 0, form: { ...vitals.fields, need: 'forms', mustAnswer: true }, questions: [] });
    const locked = (await world.owner.query(api.visits.forms.list, {})).find(item => item.key === 'vitals')!;
    expect(locked).toMatchObject({ need: 'healthAdd', mustAnswer: false, version: 1 });
    expect(locked.questions).toEqual(PRESET_FORMS.find(item => item.key === 'vitals')!.questions);
  });

  it('adds, checks, hides and brings back a form; built-in ones stay', async () => {
    const world = await setup();
    const form = { name: 'Skin', kind: 'questions' as const, again: 'visit' as const, need: 'forms' as const, staffOnly: false, mustAnswer: true, activityKeys: ['massage'], order: 0 };
    const add = (questions: FormQuestion[], name = 'Skin') => world.owner.mutation(api.visits.forms.save, { key: null, expectedRevision: 0, form: { ...form, name }, questions });
    await expect(add([])).rejects.toThrow('Add a question');
    await expect(add([question('a'), question('a')])).rejects.toThrow('same key');
    await expect(add([question('a', { type: 'choice', choices: ['One'] })])).rejects.toThrow('2 to 12');
    await expect(add([question('a')], 'Before massage')).rejects.toThrow('already a form');
    const made = await add([question('a')]);
    // "Must answer" now stops the start.
    const gate = await world.t.run(async ctx => visitGate(ctx, (await ctx.db.get(world.appointmentId))!, 'in_service'));
    expect(gate).toMatchObject({ code: 'must_answer' });
    await world.owner.mutation(api.visits.forms.archive, { key: made.key, expectedRevision: 1, archived: true });
    const nurse = await world.person('nurse', ['care']);
    expect((await nurse.query(api.visits.forms.list, {})).some(item => item.key === made.key)).toBe(false);
    await world.owner.mutation(api.visits.forms.archive, { key: made.key, expectedRevision: 2, archived: false });
    expect((await nurse.query(api.visits.forms.list, {})).some(item => item.key === made.key)).toBe(true);
    await expect(world.owner.mutation(api.visits.forms.archive, { key: 'massageq', expectedRevision: 0, archived: true })).rejects.toThrow('Built-in');
  });
});

async function activityInput(world: Setup, key: string) {
  const { key: _k, archived: _a, saved: _s, revision: _r, ...fields } = (await world.owner.query(api.visits.activities.list, {})).find(item => item.key === key)!;
  void _k; void _a; void _s; void _r;
  return fields;
}

describe('activities', () => {
  it('saves over a built-in one, and keeps a service in one activity only', async () => {
    const world = await setup();
    const massage = await activityInput(world, 'massage');
    await world.owner.mutation(api.visits.activities.save, { key: 'massage', expectedRevision: 0, activity: { ...massage, serviceIds: [world.massage] } });
    await expect(world.owner.mutation(api.visits.activities.save, { key: 'massage', expectedRevision: 0, activity: massage })).rejects.toThrow('Someone else');
    const general = await activityInput(world, 'general');
    const make = (serviceIds: Id<'services'>[], name: string) => world.owner.mutation(api.visits.activities.save, { key: null, expectedRevision: 0, activity: { ...general, name, serviceIds } });
    await expect(make([world.massage], 'Scrub')).rejects.toThrow('already in “Massage”');
    const facial = await make([world.facial], 'Facial');
    const all = await world.t.run(ctx => readActivities(ctx));
    expect(all.find(item => item.key === facial.key)).toMatchObject({ name: 'Facial', serviceIds: [world.facial], allowedDuringHold: false });
    await expect(world.owner.mutation(api.visits.activities.save, { key: 'general', expectedRevision: 0, activity: { ...general, serviceIds: [world.check] } })).rejects.toThrow('doesn\'t open from services');
  });

  it('keeps built-in steps as they are and decides what an added step needs', async () => {
    const world = await setup();
    const massage = await activityInput(world, 'massage');
    const save = (steps: typeof massage.steps) => world.owner.mutation(api.visits.activities.save, { key: 'massage', expectedRevision: 0, activity: { ...massage, steps } });
    await expect(save(massage.steps.slice(1))).rejects.toThrow('not removed');
    await expect(save([...massage.steps, { id: 'x', label: 'Extra', button: 'Go', kind: 'pay', need: 'treat', on: true }])).rejects.toThrow('can\'t be added');
    await save([...massage.steps.map(step => step.id === 'run' ? { ...step, need: 'note' as const, kind: 'tick' as const } : step),
      { id: 'skin', label: 'Skin photo', button: 'Take photo', kind: 'photo', need: 'treat', on: true }]);
    const saved = (await world.t.run(ctx => readActivities(ctx))).find(item => item.key === 'massage')!;
    expect(saved.steps.find(step => step.id === 'run')).toMatchObject({ kind: 'run', need: 'treat' });
    expect(saved.steps.find(step => step.id === 'skin')).toMatchObject({ need: 'photoAdd', own: true });
  });

  it('hides an added activity; its service falls back to General', async () => {
    const world = await setup();
    const general = await activityInput(world, 'general');
    const made = await world.owner.mutation(api.visits.activities.save, { key: null, expectedRevision: 0, activity: { ...general, name: 'Facial', serviceIds: [world.facial] } });
    await world.owner.mutation(api.visits.activities.archive, { key: made.key, expectedRevision: 1, archived: true });
    const desk = await world.person('desk', ['note']);
    expect((await desk.query(api.visits.activities.list, {})).map(item => item.key)).toEqual(PRESET_ACTIVITIES.map(item => item.key));
    await expect(world.owner.mutation(api.visits.activities.archive, { key: 'massage', expectedRevision: 0, archived: true })).rejects.toThrow('Built-in');
  });

  it('offers only customers the person may open to look at it with', async () => {
    const world = await setup();
    const setupOnly = ['setup'] as CustomerPermission[];
    const person = await world.person('boss', setupOnly);
    const found = await person.query(api.visits.activities.options, {});
    expect(found.services.map(item => item.name)).toContain('Thai Massage');
    expect(found.examples).toEqual([{ activityKey: 'massage', customerId: world.customerId, name: 'Example Customer' }]);
    await world.t.run(ctx => ctx.db.patch(world.appointmentId, { start: NOON - 86_400_000 * 3 }));
    expect((await person.query(api.visits.activities.options, {})).examples).toEqual([]);
    expect((await world.owner.query(api.visits.activities.options, {})).examples).toHaveLength(1);
  });
});

const yesBoth = { answers: { pressure: 'Gentle', scent: 'Coconut', new: false, care: true }, details: { care: 'x' } };
const openRows = async (world: World) => (await rows(world)).warnings.filter(row => row.open);
/** A second visit of the same customer on the same day. */
const secondVisit = async (world: Setup) => `a_${await world.appointment({ customerId: world.customerId })}`;

describe('audit: what is kept and who it reaches', () => {
  it('leaves no trace of which question was Yes when health answers are not kept', async () => {
    const world = await setup();
    const first = await fill(world, world.owner, { ...yesBoth, operationKey: 'u' });
    const { warnings } = await rows(world);
    expect(warnings.map(row => [row.source.kind === 'form' && row.source.questionKey, row.operationKey])).toEqual([['_unkept', 'u:_unkept']]);
    expect(await fill(world, world.owner, { ...yesBoth, operationKey: 'u' })).toEqual(first);
  });

  it.each(['review', 'vitals', 'bodyscan'])('refuses %s: the health card writes it', async formKey => {
    const world = await setup();
    healthOn();
    await agree(world);
    const check = `a_${await world.appointment({ customerId: world.customerId, serviceId: world.check })}`;
    await expect(world.owner.query(api.visits.answers.prepare, { visit: check, formKey })).rejects.toThrow('from the health card');
    await expect(fill(world, world.owner, { visit: check, formKey, answers: {} })).rejects.toThrow('from the health card');
  });

  it('names no customer to someone outside the resort branch', async () => {
    const world = await setup();
    const otherBranch = await world.t.run(ctx => seedTestBranch(ctx, 'beach-shop'));
    const outsider = await world.person('away', ['setup'], { branchIds: [otherBranch] });
    expect((await outsider.query(api.visits.activities.options, {})).examples).toEqual([]);
  });

  it('opens a form whose health questions were removed since, without the old health answers', async () => {
    const world = await setup();
    healthOn();
    await agree(world);
    await fill(world, world.owner);
    const { fields, questions } = await formInput(world, 'massageq');
    await world.owner.mutation(api.visits.forms.save, { key: 'massageq', expectedRevision: 0, form: fields, questions: questions.slice(0, 2) });
    const later = await secondVisit(world);
    expect((await world.owner.query(api.visits.answers.prepare, { visit: later, formKey: 'massageq' })).openHealth).toBe(true);
    const read = (await world.owner.query(api.visits.answers.last, { customerId: world.customerId, formKey: 'massageq' }))!;
    expect(read.answers).toEqual({ pressure: 'Medium', scent: 'Coconut' });
    expect(read.hidden.sort()).toEqual(['care', 'new']);
  });

  it('says all clear only when every dropped question is a warning Yes/No answered No', async () => {
    const world = await setup();
    const form = { name: 'Skin', kind: 'questions' as const, again: 'visit' as const, need: 'forms' as const, staffOnly: false, mustAnswer: false, activityKeys: ['massage'], order: 0 };
    const made = await world.owner.mutation(api.visits.forms.save, { key: null, expectedRevision: 0, form, questions: [question('allergy', { type: 'line', sensitivity: 'health' })] });
    await fill(world, world.owner, { formKey: made.key, answers: { allergy: 'Nut oil' } });
    const { answers, warnings } = await rows(world);
    expect(answers[0].outcome).toBe('care');
    expect(warnings.map(row => row.text)).toEqual(['Needs care. Ask before treatment.']);
    expect(JSON.stringify([answers, warnings])).not.toContain('Nut');
  });

  it('refuses firmer than gentle while a doctor says to go gently', async () => {
    const world = await setup();
    await world.t.run(ctx => ctx.db.insert('customerWarnings', { customerId: world.customerId, text: 'Gentle', sensitivity: 'care', source: { kind: 'manual' }, rule: 'gentle', from: TODAY, open: true, operationKey: 'g', by: 'x', at: 1, revision: 1 }));
    await expect(fill(world, world.owner)).rejects.toThrow('Gentle only today');
    await expect(fill(world, world.owner, { answers: { pressure: 'Gentle', scent: 'Coconut', new: false, care: false } })).resolves.toBeDefined();
  });

  it('keeps one warning per question: a later Yes updates it, a later No closes it', async () => {
    const world = await setup();
    healthOn();
    await agree(world);
    await world.t.run(ctx => ctx.db.insert('customerWarnings', { customerId: world.customerId, text: 'Surgery or pregnancy', sensitivity: 'care', source: { kind: 'manual' }, from: TODAY, open: true, operationKey: 'h', by: 'x', at: 1, revision: 1 }));
    await fill(world, world.owner, yesBoth);
    const next = await secondVisit(world);
    await fill(world, world.owner, { ...yesBoth, visit: next, details: { care: 'newer' } });
    expect((await openRows(world)).map(row => [row.source.kind, row.detail])).toEqual([['manual', undefined], ['form', 'newer']]);
    await fill(world, world.owner, { visit: await secondVisit(world) });
    expect((await openRows(world)).map(row => row.source.kind)).toEqual(['manual']);
    expect((await rows(world)).warnings.find(row => row.source.kind === 'form')!.closed).toMatchObject({ reason: `Answered No on ${TODAY}` });
  });

  it('closes no named warning from answers it may not keep unless all are No', async () => {
    const world = await setup();
    healthOn();
    await agree(world);
    await fill(world, world.owner, yesBoth);
    await agree(world, 'withdrawn', NOON - 10);
    await fill(world, world.owner, { visit: await secondVisit(world), answers: { pressure: 'Gentle', scent: 'Coconut', new: true, care: false }, details: { new: 'x' } });
    expect((await openRows(world)).map(row => row.text)).toEqual(['Surgery or pregnancy', 'Needs care. Ask before treatment.']);
    await fill(world, world.owner, { visit: await secondVisit(world) });
    expect(await openRows(world)).toEqual([]);
  });
});

describe('audit: confirmations, staff names and settings', () => {
  it('needs a carried safety answer confirmed today, and keeps which were', async () => {
    const world = await setup();
    healthOn();
    await agree(world);
    const send = (confirmed: string[]) => world.owner.mutation(api.visits.answers.save, {
      visit: world.visit, seen: { customerId: world.customerId, booking: world.massageToday, revision: 0 }, formKey: 'massageq', version: 1, language: 'en', details: {}, operationKey: 'c',
      answers: { pressure: 'Medium', scent: 'Coconut', new: false, care: false }, carried: ['pressure', 'new', 'care'], confirmed,
    });
    await expect(send(['new'])).rejects.toThrow('Ask the safety questions again');
    await send(['new', 'care']);
    expect((await rows(world)).answers[0].confirmed).toEqual(['new', 'care']);
  });

  it('leaves out who answered and when for someone without `forms`', async () => {
    const world = await setup();
    await fill(world, world.owner);
    const care = await world.person('care', ['care']);
    expect(await care.query(api.visits.answers.last, { customerId: world.customerId, formKey: 'massageq' })).toMatchObject({ by: null, at: null, date: null });
  });

  it('never lowers a question that was used as health', async () => {
    const world = await setup();
    const form = { name: 'Skin', kind: 'questions' as const, again: 'visit' as const, need: 'forms' as const, staffOnly: false, mustAnswer: false, activityKeys: ['massage'], order: 0 };
    const made = await world.owner.mutation(api.visits.forms.save, { key: null, expectedRevision: 0, form, questions: [question('a', { sensitivity: 'health' }), question('b')] });
    const save = (expectedRevision: number, questions: FormQuestion[]) => world.owner.mutation(api.visits.forms.save, { key: made.key, expectedRevision, form, questions });
    await save(1, [question('b')]);
    await save(2, [question('a'), question('b')]);
    expect((await world.owner.query(api.visits.forms.list, {})).find(item => item.key === made.key)!.questions.map(item => item.sensitivity)).toEqual(['health', 'plain']);
  });
});
