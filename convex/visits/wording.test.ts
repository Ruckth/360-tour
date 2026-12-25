// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import thai from '../../messages/visit/th.json';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';

/** A signed form keeps what the customer read in their own language: visits/answers. */

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));
type World = Awaited<ReturnType<typeof visitWorld>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('HEALTH_RECORDS_ENABLED', '');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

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
const sign = async (world: Setup, more: { language?: 'en' | 'th'; operationKey?: string } = {}) => world.owner.mutation(api.visits.answers.save, {
  visit: world.visit, seen: { customerId: world.customerId, booking: world.massageToday, revision: 0 }, formKey: 'massagec', version: 1, answers: {}, language: more.language ?? 'th', carried: [], confirmed: [], details: {},
  operationKey: more.operationKey ?? 'signed', signatureFileId: await signature(world),
});
const stored = (world: Setup) => world.t.run(ctx => ctx.db.query('visitFormAnswers').take(10));
const read = async (world: Setup, client: Pick<Setup['owner'], 'query'>, formKey = 'massagec') =>
  (await client.query(api.visits.answers.compare, { customerId: world.customerId, formKey, limit: 5 })).answers;

describe('the words a signer read', () => {
  it('are kept line by line in their language, and stay when the translation changes later', async () => {
    const world = await setup();
    const before = thai.text.massageConsent;
    await sign(world);
    const wording = { name: thai.text.massageConsentName, lines: [{ key: 'text', text: before }, { key: 'sign', text: thai.ui.signature }] };
    expect(await stored(world)).toMatchObject([{ language: 'th', wording }]);
    thai.text.massageConsent = 'Another translation';
    try {
      expect(await read(world, world.owner)).toMatchObject([{ wording, signed: true, signer: 'Example Customer', signatureFileId: (await stored(world))[0].signatureFileId }]);
    } finally { thai.text.massageConsent = before; }
  });

  it('are the form\'s own where there is no translation, and choices keep their own values', async () => {
    const world = await setup();
    await world.t.run(ctx => ctx.db.insert('visitFormVersions', {
      formKey: 'massagec', version: 1, name: 'Massage consent', createdAt: 1, createdBy: 'x', questions: [
        { key: 'own', label: 'Written in Settings', type: 'info', sensitivity: 'plain' },
        { key: 'pick', label: 'Pressure', type: 'choice', sensitivity: 'plain', choices: ['Gentle', 'Hot stones'] },
        { key: 'sign', label: 'Signature', type: 'signature', sensitivity: 'plain' },
      ],
    }));
    await world.owner.mutation(api.visits.answers.save, {
      visit: world.visit, seen: { customerId: world.customerId, booking: world.massageToday, revision: 0 }, formKey: 'massagec', version: 1, answers: { pick: 'Gentle' }, language: 'th', carried: [], confirmed: [], details: {},
      operationKey: 'own', signatureFileId: await signature(world),
    });
    expect((await stored(world))[0].wording!.lines).toEqual([
      { key: 'own', text: 'Written in Settings' },
      { key: 'pick', text: thai.text.pressure, choices: [{ value: 'Gentle', text: thai.text.gentle }, { value: 'Hot stones', text: 'Hot stones' }] },
      { key: 'sign', text: thai.ui.signature },
    ]);
  });

  it('are not kept for a form in its own language or without a signature, and a replay writes nothing twice', async () => {
    const world = await setup();
    const first = await sign(world, { language: 'en' });
    expect((await stored(world))[0]).not.toHaveProperty('wording');
    await world.owner.mutation(api.visits.answers.save, {
      visit: world.visit, seen: { customerId: world.customerId, booking: world.massageToday, revision: first.visitRevision }, formKey: 'massageq', version: 1, language: 'th',
      answers: { pressure: 'Medium', scent: 'Coconut', new: false, care: false }, carried: [], confirmed: [], details: {}, operationKey: 'unsigned',
    });
    expect((await stored(world)).filter(row => row.wording)).toEqual([]);
    await sign(world, { operationKey: 'signed' }).catch(() => undefined);
    expect(await stored(world)).toHaveLength(2);
  });

  it('and the signature are not sent to someone without the form\'s permission', async () => {
    const world = await setup();
    await sign(world);
    const [care] = await read(world, await world.person('care', ['care']));
    expect(care).toMatchObject({ wording: { name: thai.text.massageConsentName }, signatureFileId: null, by: null, at: null });
    for (const access of [['treat'], ['book', 'photoSee']] as const) {
      expect(await read(world, await world.person(access.join('-'), [...access]))).toEqual([]);
    }
  });
});
