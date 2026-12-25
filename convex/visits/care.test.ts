// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { CustomerPermission } from '../shared/customerPermissions';
import { addDays } from '../shared/dates';
import { resolveCommerceSettings } from '../commerce/validators';
import { termsOf } from '../pos/private/paymentCommerce';
import type { BodySpot } from '../shared/bodyMap';
import { insertFixture } from '../testing/completeFixture.test-support';
import { seedTestBranch } from '../testing/staff.test-support';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';

/** visits/care: body map, pressure and scent, the visit's note, last visits and package sessions. */

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const SPOTS: BodySpot[] = [{ side: 'front', zone: 'knee-R', mark: 'avoid' }, { side: 'back', zone: 'low', mark: 'focus' }];

async function setup() {
  const world = await visitWorld(modules);
  const appointmentId = await world.appointment({ customerId: world.customerId, status: 'arrived' });
  const therapist = await world.person('therapist', ['care', 'treat', 'note']);
  return { ...world, appointmentId, visit: `a_${appointmentId}`, therapist };
}
type Setup = Awaited<ReturnType<typeof setup>>;
type Client = Setup['therapist'];

let keys = 0;
const head = (world: Setup, more: { visit?: string; booking?: string; revision?: number; customerId?: Id<'customers'> | null; operationKey?: string } = {}) => ({
  visit: more.visit ?? world.visit, seen: { customerId: more.customerId === undefined ? world.customerId : more.customerId, booking: more.booking ?? world.massageToday, revision: more.revision ?? 0 },
  operationKey: more.operationKey ?? `care-${++keys}`,
});
const saveMap = (world: Setup, client: Client, more: Parameters<typeof head>[1] & { spots?: typeof SPOTS; pressure?: 'gentle' | 'medium' | 'firm' | null; scent?: string | null } = {}) => {
  const { spots, pressure, scent, ...rest } = more;
  return client.mutation(api.visits.care.saveMap, { ...head(world, rest), spots: spots ?? SPOTS, ...(pressure !== undefined ? { pressure } : {}), ...(scent !== undefined ? { scent } : {}) });
};
const saveChoice = (world: Setup, client: Client, pressure: 'gentle' | 'medium' | 'firm' | null, more: Parameters<typeof head>[1] = {}) =>
  client.mutation(api.visits.care.savePreferences, { ...head(world, more), pressure, scent: 'Coconut' });
/** `base` left out: the draft started from the note as it is now. */
const saveNote = async (world: Setup, client: Client, more: Parameters<typeof head>[1] & { text?: string; quick?: string[]; base?: number; warn?: boolean } = {}) => {
  const { text, quick, base, warn: warning, ...rest } = more;
  const args = head(world, rest);
  const now = base ?? await world.t.run(async ctx => {
    const visit = (await ctx.db.query('visits').take(50)).find(row => `a_${row.appointmentId}` === args.visit && row.supersededAt === undefined && row.customerId === args.seen.customerId);
    return visit ? (await ctx.db.query('careNotes').withIndex('by_visitId', q => q.eq('visitId', visit._id)).unique())?.revision ?? 0 : 0;
  });
  return client.mutation(api.visits.care.saveNote, { ...args, text: text ?? '', quick: quick ?? ['Neck tight'], base: now, ...(warning ? { warn: true } : {}) });
};
const rows = (world: Setup) => world.t.run(async ctx => ({
  maps: await ctx.db.query('bodyMaps').take(20), notes: await ctx.db.query('careNotes').take(20),
  edits: await ctx.db.query('visitCareEdits').take(20), visits: await ctx.db.query('visits').take(20),
}));
const history = (world: Setup, client: Client, more: { limit?: number; before?: string; activityKey?: string } = {}) =>
  client.query(api.visits.care.history, { customerId: world.customerId, limit: more.limit ?? 10, ...(more.before ? { before: more.before } : {}), ...(more.activityKey ? { activityKey: more.activityKey } : {}) });
const warn = (world: Setup, rule: 'gentle' | 'hold') => world.t.run(ctx => ctx.db.insert('customerWarnings', {
  customerId: world.customerId, text: 'Private words', sensitivity: 'health', source: { kind: 'manual' }, rule, from: addDays(TODAY, -1), open: true, operationKey: `w-${rule}`, by: 'x', at: 1, revision: 1,
}));
const give = (world: Setup, to: Id<'customers'>) => world.t.run(ctx => ctx.db.patch(world.appointmentId, { attendeeId: to }));
const another = (world: Setup, more: { mergedInto?: Id<'customers'> } = {}) => world.t.run(ctx => ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1, ...more }));
/** A finished visit of an earlier day, with whatever the owner writes on it. */
async function past(world: Setup, daysAgo: number, write: { spots?: typeof SPOTS; note?: string; pressure?: 'firm' } = {}) {
  const id = await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -daysAgo), status: 'completed' });
  let revision = 0;
  const about = { visit: `a_${id}`, booking: await world.shown(`a_${id}`) };
  if (write.spots) revision = (await saveMap(world, world.owner, { ...about, spots: write.spots, pressure: write.pressure })).revision;
  if (write.note) await saveNote(world, world.owner, { ...about, revision, text: write.note });
  return id;
}

const writes: [string, CustomerPermission, (world: Setup, client: Client, more?: Parameters<typeof head>[1]) => Promise<{ revision: number }>][] = [
  ['saveMap', 'treat', saveMap],
  ['savePreferences', 'treat', (world, client, more) => saveChoice(world, client, 'medium', more)],
  ['saveNote', 'note', saveNote],
];

describe.each(writes)('care:%s', (_name, need, save) => {
  it('refuses without its switch, and while the visit page is off', async () => {
    const world = await setup();
    const rest = (['care', 'treat', 'note', 'forms', 'healthSee'] as const).filter(key => key !== need);
    await expect(save(world, await world.person('rest', [...rest]))).rejects.toThrow('Not authorized');
    await expect(save(world, await world.person('plain'))).rejects.toThrow('Not authorized');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(save(world, world.owner)).rejects.toThrow('switched off');
    expect(await rows(world)).toMatchObject({ maps: [], notes: [], visits: [] });
  });

  it('saves a retry once and refuses a page that is behind', async () => {
    const world = await setup();
    const first = await save(world, world.therapist, { operationKey: 'same' });
    expect(await save(world, world.therapist, { operationKey: 'same' })).toEqual(first);
    await expect(save(world, world.therapist, { revision: 0 })).rejects.toThrow('Someone else changed this visit');
    const { maps, notes, visits, edits } = await rows(world);
    expect([maps.length + notes.length, visits.length, edits.length]).toEqual([1, 1, 0]);
  });

  it('never lands on the person the visit was given to', async () => {
    const world = await setup();
    const first = await save(world, world.therapist);
    const other = await another(world);
    await give(world, other);
    await expect(save(world, world.owner, { revision: first.revision })).rejects.toThrow('Someone else changed this visit');
    const { maps, notes } = await rows(world);
    expect([...maps, ...notes].map(row => row.customerId)).toEqual([world.customerId]);
    // The same booking for the new person starts clean.
    await save(world, world.owner, { customerId: other });
    expect((await rows(world)).visits.filter(row => row.supersededAt === undefined)).toMatchObject([{ customerId: other }]);
  });

  it('needs a linked customer', async () => {
    const world = await setup();
    const unlinked = `a_${await world.appointment({ status: 'arrived' })}`;
    await expect(save(world, world.therapist, { visit: unlinked, customerId: null })).rejects.toThrow('Link a customer');
  });
});

describe('care:saveMap', () => {
  it('ticks the body step in the same write and keeps what an edit replaces', async () => {
    const world = await setup();
    const first = await saveMap(world, world.therapist, { pressure: 'medium', scent: 'Coconut' });
    expect((await rows(world)).visits).toMatchObject([{ steps: [{ id: 'body', state: 'done', by: 'therapist@example.com' }] }]);
    await saveMap(world, world.therapist, { revision: first.revision, spots: SPOTS.slice(1) });
    const { maps, edits } = await rows(world);
    // Back before front, head to toe; pressure and scent stay when they are not sent.
    expect(maps).toMatchObject([{ spots: [{ zone: 'low' }], pressure: 'medium', scent: 'Coconut', revision: 2 }]);
    expect(edits).toMatchObject([{ by: 'therapist@example.com', before: { kind: 'map', spots: [{ zone: 'low' }, { zone: 'knee-R' }] } }]);
  });

  it('refuses a part that is not on the body, or marked twice', async () => {
    const world = await setup();
    for (const spots of [[{ side: 'back' as const, zone: 'tail', mark: 'focus' as const }], [SPOTS[0], { ...SPOTS[0], mark: 'focus' as const }]]) {
      await expect(saveMap(world, world.therapist, { spots })).rejects.toThrow('Mark the body map again');
    }
    expect((await rows(world)).visits).toEqual([]);
  });

  it('refuses a booking that was cancelled', async () => {
    const world = await setup();
    await world.t.run(ctx => ctx.db.patch(world.appointmentId, { status: 'cancelled' }));
    await expect(saveMap(world, world.owner)).rejects.toThrow('cancelled');
  });
});

describe('gentle only', () => {
  it.each(['gentle', 'hold'] as const)('a %s rule refuses firmer on the server and gives no reason', async rule => {
    const world = await setup();
    const hands = await world.person('hands', ['treat']);
    const firm = await saveChoice(world, hands, 'firm');
    await warn(world, rule);
    for (const pressure of ['medium', 'firm'] as const) {
      await expect(saveChoice(world, hands, pressure, { revision: firm.revision })).rejects.toThrow(/^(?!.*Private).*Gentle only today/);
      await expect(saveMap(world, hands, { revision: firm.revision, pressure })).rejects.toThrow('Gentle only today');
    }
    // The choice made before the rule reads, and is confirmed, as gentle.
    const read = await hands.query(api.visits.care.current, { visit: world.visit });
    expect(read.map).toMatchObject({ pressure: 'gentle', gentle: true });
    expect(JSON.stringify(read)).not.toContain('Private');
    await saveMap(world, hands, { revision: firm.revision });
    expect((await rows(world)).maps).toMatchObject([{ pressure: 'gentle' }]);
    expect(await hands.query(api.visits.warnings.rules, { customerId: world.customerId })).toEqual({ hold: rule === 'hold', gentle: rule === 'gentle' });
  });

  it('pressure alone does not count as a confirmed map', async () => {
    const world = await setup();
    await saveChoice(world, world.therapist, 'medium');
    expect((await world.therapist.query(api.visits.care.current, { visit: world.visit })).map).toMatchObject({ mapped: false, pressure: 'medium' });
    expect((await rows(world)).visits).toMatchObject([{ steps: [] }]);
    await saveMap(world, world.therapist, { revision: 2 });
    expect((await world.therapist.query(api.visits.care.current, { visit: world.visit })).map).toMatchObject({ mapped: true, pressure: 'medium' });
  });
});

describe('care:saveNote', () => {
  it('ticks the note step, keeps the earlier words and needs something to say', async () => {
    const world = await setup();
    const first = await saveNote(world, world.therapist);
    await saveNote(world, world.therapist, { revision: first.revision, text: 'Left knee sore', quick: [] });
    const { notes, edits, visits } = await rows(world);
    expect(notes).toMatchObject([{ text: 'Left knee sore', quick: [] }]);
    expect(edits).toMatchObject([{ before: { kind: 'note', quick: ['Neck tight'] } }]);
    expect(visits).toMatchObject([{ steps: [{ id: 'note', state: 'done' }] }]);
    await expect(saveNote(world, world.therapist, { revision: 2, quick: [], text: '  ' })).rejects.toThrow('Tap a quick note');
    await expect(saveNote(world, world.therapist, { revision: 2, text: 'x'.repeat(1001) })).rejects.toThrow('under 1001');
    // Nothing of it goes to the appointment.
    expect(await world.t.run(ctx => ctx.db.get(world.appointmentId))).not.toHaveProperty('notes');
  });
});

describe('care:current', () => {
  it('sends each part only to who may see it', async () => {
    const world = await setup();
    await saveMap(world, world.therapist);
    await saveNote(world, world.therapist, { revision: 2 });
    const read = async (access: CustomerPermission[]) => (await world.person(access.join('-') || 'nobody', access)).query(api.visits.care.current, { visit: world.visit });
    expect(await read(['treat'])).not.toHaveProperty('note');
    expect(await read(['note'])).toEqual({ noteVersion: 1 });
    expect(await read(['care'])).toMatchObject({ map: { mapped: true }, note: { quick: ['Neck tight'], by: 'Staff' } });
    await expect(read(['forms'])).rejects.toThrow('Not authorized');
  });

  it('shows what was answered when booking, and "discuss on arrival" as no answer', async () => {
    const world = await setup();
    const field = (key: string) => ({ key, label: key, type: 'choice' as const, purpose: 'p', subject: 'activity' as const, stage: 'beforeService' as const, audience: ['desk' as const], visibility: 'standard' as const, required: false });
    await world.t.run(ctx => ctx.db.insert('appointmentIntakeAnswers', {
      appointmentId: world.appointmentId, subject: 'activity', bookingAnswers: {}, snapshot: { revision: '1', fields: [field('pressure'), field('scent')] },
      beforeServiceAnswers: { pressure: 'Firm', scent: 'Discuss on arrival' }, revision: 1,
    }));
    const read = await world.therapist.query(api.visits.care.current, { visit: world.visit });
    expect(read.map?.asked).toEqual([{ key: 'pressure', value: 'firm', from: 'booking' }]);
    expect(read.map?.scents).toEqual(['Unscented', 'Lemongrass', 'Coconut']);
  });
});

/** The treatment of the visit really began. */
const started = (world: Setup) => world.t.run(async ctx => {
  for (const visit of await ctx.db.query('visits').take(20)) await ctx.db.patch(visit._id, { startedAt: NOON });
});

describe('a form answered after the body map', () => {
  const answer = async (world: Setup, client: Client, revision: number, pressure: string, scent: string, operationKey = 'form-1') =>
    client.mutation(api.visits.answers.save, {
      visit: world.visit, seen: { customerId: world.customerId, booking: world.massageToday, revision }, formKey: 'massageq', version: 1, language: 'en',
      answers: { pressure, scent, new: false, care: false }, carried: [], confirmed: [], details: {}, seenAnswer: await world.newestAnswer(world.visit, 'massageq'), operationKey,
    });
  const map = async (world: Setup) => (await world.therapist.query(api.visits.care.current, { visit: world.visit })).map!;

  it('wins over the pressure and scent saved before, and keeps the earlier version', async () => {
    const world = await setup(), desk = await world.person('desk', ['forms', 'care', 'treat']);
    const first = await saveMap(world, world.therapist, { pressure: 'medium', scent: 'Coconut' });
    await answer(world, desk, first.revision, 'Gentle', 'Unscented');
    expect(await map(world)).toMatchObject({ pressure: 'gentle', scent: 'Unscented', mapped: true, spots: [{ zone: 'low' }, { zone: 'knee-R' }] });
    const { edits, maps } = await rows(world);
    expect(edits.map(row => row.before)).toMatchObject([{ kind: 'map', pressure: 'medium', scent: 'Coconut' }]);
    expect(maps).toHaveLength(1);
  });

  it('is what the map shows also before anything was marked, and a later tap wins over it', async () => {
    const world = await setup(), desk = await world.person('desk', ['forms', 'care', 'treat']);
    const saved = await answer(world, desk, 0, 'Gentle', 'Lemongrass');
    expect(await map(world)).toMatchObject({ pressure: 'gentle', scent: 'Lemongrass', mapped: false });
    await saveChoice(world, world.therapist, 'firm', { revision: saved.visitRevision });
    expect(await map(world)).toMatchObject({ pressure: 'firm', scent: 'Coconut' });
  });
});

describe('care:saveNote with another person writing', () => {
  it('refuses a draft that started from an older note, and keeps both once joined', async () => {
    const world = await setup();
    const first = await saveNote(world, world.therapist, { text: 'First', base: 0 });
    await expect(saveNote(world, world.owner, { revision: first.revision, text: 'Second', base: 0 })).rejects.toThrow('Someone else saved a note');
    expect((await rows(world)).notes).toMatchObject([{ text: 'First', revision: 1 }]);
    await saveNote(world, world.owner, { revision: first.revision, text: 'First\nSecond', base: 1 });
    expect((await rows(world)).notes).toMatchObject([{ text: 'First\nSecond', revision: 2 }]);
  });

  it('tells the version of the note, not its words, to someone who only writes', async () => {
    const world = await setup();
    await saveNote(world, world.therapist, { text: 'Private words' });
    const read = await (await world.person('writer', ['note'])).query(api.visits.care.current, { visit: world.visit });
    expect(read).toEqual({ noteVersion: 1 });
  });

  it('can keep the note as a warning at every visit, in the same write', async () => {
    const world = await setup();
    const first = await saveNote(world, world.therapist, { text: 'Fell on the left hip', warn: true, operationKey: 'warned' });
    await saveNote(world, world.therapist, { text: 'Fell on the left hip', warn: true, operationKey: 'warned', base: 0 });
    const open = () => world.therapist.query(api.visits.warnings.list, { customerId: world.customerId });
    expect((await open()).warnings).toMatchObject([{ text: 'Fell on the left hip', source: 'manual', rule: null }]);
    await saveNote(world, world.therapist, { revision: first.revision, text: '', quick: ['Neck tight', 'Sore feet'], warn: true });
    expect((await open()).warnings.map(row => row.text).sort()).toEqual(['Fell on the left hip', 'Neck tight, Sore feet']);
    expect(await world.t.run(ctx => ctx.db.query('customerWarnings').take(5))).toMatchObject([{ sensitivity: 'care' }, { sensitivity: 'care' }]);
  });

  it('writes no warning unless asked, and keeps every word of a long one', async () => {
    const world = await setup(), long = 'Careful. '.repeat(40).trim();
    const first = await saveNote(world, world.therapist, { text: 'Plain' });
    expect(await world.t.run(ctx => ctx.db.query('customerWarnings').take(5))).toEqual([]);
    await saveNote(world, world.therapist, { revision: first.revision, text: long, warn: true });
    const [row] = await world.t.run(ctx => ctx.db.query('customerWarnings').take(5));
    expect([row.text.length <= 200, row.detail]).toEqual([true, long]);
  });
});

describe('a record that no longer fits its booking', () => {
  it('is a last visit only if that visit really started', async () => {
    const world = await setup();
    await saveNote(world, world.therapist);
    await world.t.run(ctx => ctx.db.patch(world.appointmentId, { serviceId: world.facial }));
    expect((await history(world, world.owner)).visits).toEqual([]);
    await started(world);
    expect((await history(world, world.owner)).visits).toMatchObject([{ what: 'Massage', note: { quick: ['Neck tight'] } }]);
  });
});

describe('the booking\'s own note in last visits', () => {
  const booked = async (world: Setup) => {
    const id = await past(world, 5);
    await world.t.run(ctx => ctx.db.patch(id, { notes: 'Likes the corner room' }));
    return id;
  };
  const seen = async (world: Setup, client: Client) => (await history(world, client, { before: world.visit })).visits;

  it('is labelled apart, for someone without a list and for a list with book who reaches the customer', async () => {
    const world = await setup();
    await booked(world);
    expect(await seen(world, world.owner)).toMatchObject([{ booking: 'Likes the corner room' }]);
    expect(await seen(world, await world.person('front', ['care', 'book']))).toMatchObject([{ booking: 'Likes the corner room' }]);
    expect((await seen(world, world.owner))[0]).not.toHaveProperty('note');
  });

  it('is not in the answer without book, without care, or written back', async () => {
    const world = await setup();
    await booked(world);
    for (const access of [['care', 'treat', 'note'], ['book', 'treat']] as const) {
      const read = await seen(world, await world.person(access.join('-'), [...access]));
      expect(read).toHaveLength(1);
      expect(JSON.stringify(read)).not.toContain('corner');
    }
    expect((await rows(world)).notes).toEqual([]);
  });
});

describe('a finished visit', () => {
  it('keeps the pressure it had when only the scent is chosen, also after a doctor\'s rule', async () => {
    const world = await setup();
    const first = await saveMap(world, world.therapist, { pressure: 'firm' });
    await world.t.run(ctx => ctx.db.patch(world.appointmentId, { status: 'completed' }));
    await warn(world, 'gentle');
    expect((await world.therapist.query(api.visits.care.current, { visit: world.visit })).map).toMatchObject({ pressure: 'firm', gentle: false });
    await world.therapist.mutation(api.visits.care.savePreferences, { ...head(world, { revision: first.revision }), scent: 'Coconut' });
    expect((await rows(world)).maps).toMatchObject([{ pressure: 'firm', scent: 'Coconut' }]);
  });
});

describe('care:history', () => {
  it('lists the visits before this one, newest first, each part for who may see it', async () => {
    const world = await setup();
    await past(world, 40, { spots: SPOTS, note: 'First words', pressure: 'firm' });
    await past(world, 20, { note: 'Second words' });
    await past(world, 10);
    await world.appointment({ customerId: world.customerId, date: addDays(TODAY, -5), status: 'no_show' });
    await saveNote(world, world.therapist);
    const all = await history(world, world.therapist, { before: world.visit });
    expect(all.visits.map(item => [item.date, item.note?.text, item.map?.spots.length])).toEqual([
      [addDays(TODAY, -10), undefined, undefined], [addDays(TODAY, -20), 'Second words', undefined], [addDays(TODAY, -40), 'First words', 2],
    ]);
    expect(all.visits[2]).toMatchObject({ what: 'Thai Massage', withName: 'Example Therapist', activityKey: 'massage', map: { pressure: 'firm', mapped: true } });
    expect((await history(world, world.therapist)).visits[0].date).toBe(TODAY);
    const hands = await history(world, await world.person('hands', ['treat']), { before: world.visit });
    expect(hands.visits.every(item => !('note' in item))).toBe(true);
    expect(JSON.stringify(hands)).not.toContain('words');
    expect((await history(world, world.therapist, { activityKey: 'health' })).visits).toEqual([]);
  });

  it('answers at most 20 and says there is more', async () => {
    const world = await setup();
    for (let day = 1; day <= 23; day++) await past(world, day);
    const few = await history(world, world.therapist, { limit: 3, before: world.visit });
    expect(few).toMatchObject({ more: true, visits: [{ date: addDays(TODAY, -1) }, {}, {}] });
    expect((await history(world, world.therapist, { limit: 500, before: world.visit })).visits).toHaveLength(20);
    const next = await history(world, world.therapist, { limit: 3, before: few.visits[2].key });
    expect(next.visits[0].date).toBe(addDays(TODAY, -4));
  });

  it('keeps a note with the person it is about after the booking moved to another', async () => {
    const world = await setup();
    await saveNote(world, world.therapist);
    await started(world);
    const other = await another(world);
    await give(world, other);
    const mine = await history(world, world.owner);
    expect(mine.visits).toMatchObject([{ what: 'Massage', withName: null, note: { quick: ['Neck tight'] } }]);
    expect((await world.owner.query(api.visits.care.history, { customerId: other, limit: 5 })).visits).toEqual([]);
  });

  it('reads merged profiles as one person', async () => {
    const world = await setup();
    const alias = await another(world, { mergedInto: world.customerId });
    await world.appointment({ customerId: alias, date: addDays(TODAY, -3), status: 'completed' });
    expect((await history(world, world.therapist, { before: world.visit })).visits).toHaveLength(1);
  });

  it('refuses without care or treat, a customer who is not here today, someone else\'s cursor, and while off', async () => {
    const world = await setup();
    await expect(history(world, await world.person('writer', ['note']))).rejects.toThrow('Not authorized');
    await expect(history(world, await world.person('plain'))).rejects.toThrow('Not authorized');
    const other = await another(world);
    const theirs = `a_${await world.appointment({ customerId: other, date: addDays(TODAY, 1) })}`;
    await expect(world.therapist.query(api.visits.care.history, { customerId: other, limit: 5 })).rejects.toThrow('isn\'t open to you');
    await expect(history(world, world.therapist, { before: theirs })).rejects.toThrow('Open the visit again');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(history(world, world.owner)).rejects.toThrow('switched off');
  });
});

describe('care:packages', () => {
  const grant = (world: Setup, more: { name: string; units: number; expiresAt?: number; paused?: boolean; branchId?: Id<'branches'> }) => world.t.run(async ctx => {
    const expiresAt = more.expiresAt ?? NOON + 86_400_000;
    const orderId = await insertFixture(ctx, 'orders', { status: 'paid', updatedAt: 1, revision: 0, hasItems: true, itemCount: 1, total: 100, currency: 'THB', createdAt: 1, createdBy: 'x' } as never);
    const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'package', name: more.name, currency: 'THB', qty: 1, unitPrice: 100, createdAt: 1 } as never);
    const packageId = await ctx.db.insert('packages', { name: more.name, status: 'active', sort: 0, revision: 0 });
    const packageVersionId = await ctx.db.insert('packageVersions', { packageId, version: 1, name: more.name, price: 100, validityDays: 365, allowTransfer: false, contents: [], estimatedSplit: [] });
    await ctx.db.insert('sessionGrants', {
      ownerId: world.customerId, branchId: more.branchId ?? world.branchId, orderId, lineId, contentKey: 'massage', packageVersionId, total: 10, used: 10 - more.units,
      paidUnits: more.units, goodwillUnits: 0, returnedUnits: 0, paidShare: 100, expiresAt, issuedTerms: { expiresAt, serviceIds: [], allowTransfer: false },
      settingsRevision: 0, terms: termsOf(resolveCommerceSettings(null)), grantServiceIds: [], revision: 0, ...(more.paused ? { pause: { startedAt: 1 } } : {}),
    });
  });

  it('counts only what can still be used at any branch, soonest to run out first, names another branch, without money', async () => {
    const world = await setup();
    const elsewhere = await world.t.run(ctx => seedTestBranch(ctx, 'second'));
    await grant(world, { name: 'Later', units: 7, expiresAt: NOON + 2 * 86_400_000 });
    await grant(world, { name: 'Sooner', units: 1 });
    await grant(world, { name: 'Used up', units: 0 });
    await grant(world, { name: 'Paused', units: 3, paused: true });
    await grant(world, { name: 'Ran out', units: 3, expiresAt: NOON - 1 });
    await grant(world, { name: 'Other branch', units: 3, branchId: elsewhere, expiresAt: NOON + 3 * 86_400_000 });
    const branch = (await world.t.run(ctx => ctx.db.get(elsewhere)))!.name;
    const read = await world.therapist.query(api.visits.care.packages, { customerId: world.customerId });
    expect(read.packages).toEqual([
      { name: 'Sooner', left: 1, total: 10, until: NOON + 86_400_000, at: null }, { name: 'Later', left: 7, total: 10, until: NOON + 2 * 86_400_000, at: null },
      { name: 'Other branch', left: 3, total: 10, until: NOON + 3 * 86_400_000, at: branch },
    ]);
  });

  it('refuses who has no list, a customer not here today, and while off', async () => {
    const world = await setup();
    const read = (client: Client, customerId = world.customerId) => client.query(api.visits.care.packages, { customerId });
    expect(await read(world.therapist)).toEqual({ packages: [], more: false });
    await expect(read(await world.person('plain'))).rejects.toThrow('Not authorized');
    const away = await another(world);
    await world.appointment({ customerId: away, date: addDays(TODAY, 1) });
    await expect(read(world.therapist, away)).rejects.toThrow('isn\'t open to you');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(read(world.owner)).rejects.toThrow('switched off');
  });
});
