// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { CustomerPermission } from './shared/customerPermissions';
import { NOON, visitWorld } from './testing/customerVisit.test-support';

/** The notes the visit page shows of a booking, and what it says about notes a person can't read. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const world = await visitWorld(modules);
  const appointmentId = await world.appointment({ customerId: world.customerId });
  await world.t.run(ctx => ctx.db.patch(appointmentId, { notes: 'Gentle pressure' }));
  const as = (name: string, access: CustomerPermission[]) => world.person(name, access);
  return { ...world, appointmentId, as };
}

describe('today’s booking note on the visit page', () => {
  it('shows to whoever reads it on the booking panel: a list needs "book" and the customer within reach', async () => {
    const world = await setup();
    const note = async (client: typeof world.owner) => (await client.query(api.visits.visit.open, { customerId: world.customerId })).visit!.bookingNote;
    expect(await note(world.owner)).toBe('Gentle pressure');
    expect(await note(await world.as('desk', ['book']))).toBe('Gentle pressure');
    expect(await note(await world.as('therapist', ['care', 'treat']))).toBeNull();
  });

  it('is the desk’s note of a stay too', async () => {
    const world = await setup();
    const bookingId = await world.stay('2026-11-09', '2026-11-12', { customerId: world.customerId });
    await world.t.run(ctx => ctx.db.patch(bookingId, { adminNotes: 'Late arrival' }));
    const open = await world.owner.query(api.visits.visit.open, { visit: `b_${bookingId}_2026-11-10` });
    expect(open.visit!.bookingNote).toBe('Late arrival');
  });
});

describe('whether this person reads every note', () => {
  it('is the same whether or not a note is there', async () => {
    const world = await setup();
    const every = async (client: typeof world.owner) => (await client.query(api.visits.care.history, { customerId: world.customerId, limit: 5 })).everyNote;
    expect(await every(world.owner)).toBe(true);
    expect(await every(await world.as('lead', ['care', 'book']))).toBe(true);
    expect(await every(await world.as('therapist', ['care', 'treat']))).toBe(false);
    expect(await every(await world.as('helper', ['treat']))).toBe(false);
  });
});
