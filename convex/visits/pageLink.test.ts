// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { visitKey } from '../shared/visitKey';

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const appointmentKey = (appointmentId: string) => visitKey({ kind: 'appointment', appointmentId });

it('links only to a page that opens for that person', async () => {
  const world = await visitWorld(modules);
  const today = appointmentKey(await world.appointment({ customerId: world.customerId }));
  const later = appointmentKey(await world.appointment({ date: '2026-11-20' }));
  const nurse = await world.person('nurse', ['note']);
  const nobody = await world.person('nobody', []);
  const everyone = await world.person('everyone', ['note', 'openAll']);

  expect(await nurse.query(api.visits.pageLink.target, { visit: today })).toEqual({ customerId: world.customerId, name: 'Example Customer' });
  expect(await nurse.query(api.visits.pageLink.target, { customerId: world.customerId })).toEqual({ customerId: world.customerId, name: 'Example Customer' });
  // Another day's visit of nobody who is here today.
  expect(await nurse.query(api.visits.pageLink.target, { visit: later })).toBeNull();
  expect(await everyone.query(api.visits.pageLink.target, { visit: later })).toEqual({ customerId: null, name: null });
  expect(await nurse.query(api.visits.pageLink.target, { visit: 'a_nothing' })).toBeNull();
  expect(await nurse.query(api.visits.pageLink.target, {})).toBeNull();
  await expect(nobody.query(api.visits.pageLink.target, { visit: today })).rejects.toThrow();
});

it('answers the visits Today lists in one question, as each link would', async () => {
  const world = await visitWorld(modules);
  const at = (hour: number) => ({ start: NOON + hour * 3_600_000, end: NOON + (hour + 1) * 3_600_000 });
  const appointments = await Promise.all([3, 1, 2, 5, 4, 9, 8, 7, 6].map(async hour => { const id = await world.appointment({ customerId: world.customerId }); await world.t.run(ctx => ctx.db.patch(id, at(hour))); return id; }));
  const gone = await world.appointment({ customerId: world.customerId });
  await world.t.run(ctx => ctx.db.patch(gone, { ...at(-2) }));
  const done = await world.appointment({ customerId: world.customerId });
  await world.t.run(ctx => ctx.db.patch(done, { ...at(0), status: 'completed' }));
  const arriving = await world.stay(TODAY, '2026-11-12', { customerId: world.customerId });
  await world.t.run(ctx => ctx.db.patch(arriving, { guestName: 'Ann' }));
  const unpaid = await world.stay(TODAY, '2026-11-13', { customerId: world.customerId });
  await world.t.run(ctx => ctx.db.patch(unpaid, { guestName: 'Bee', status: 'pending', source: 'web' }));
  const inHouse = await world.stay(TODAY, '2026-11-14', { customerId: world.customerId });
  await world.t.run(ctx => ctx.db.patch(inHouse, { stayStatus: 'checked_in' }));
  const nurse = await world.person('nurse', ['note']);

  const answer = await nurse.query(api.visits.pageLink.today, {});
  const stays = [arriving, unpaid].map(bookingId => visitKey({ kind: 'stay', bookingId, date: TODAY }));
  // The eight next open ones by time, as many as Today's list shows; no stay that has arrived, no treatment that is over.
  expect(answer.map(row => row.visit)).toEqual([...stays, ...[1, 2, 0, 4, 3, 8, 7, 6].map(index => appointmentKey(appointments[index]!))]);
  for (const { visit, found } of answer) expect(found).toEqual(await nurse.query(api.visits.pageLink.target, { visit }));
  expect(answer.find(row => row.visit === stays[1])!.found).toBeNull();
  await expect((await world.person('nobody', [])).query(api.visits.pageLink.today, {})).rejects.toThrow();
  // Someone being erased is not named, not even by the number of their visit.
  await world.t.run(ctx => ctx.db.patch(world.customerId, { erasingAt: NOON }));
  expect(await nurse.query(api.visits.pageLink.today, {})).toEqual([]);
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  await expect(nurse.query(api.visits.pageLink.today, {})).rejects.toThrow();
});

it('gives no link to the customer of an unpaid online stay, and one once it is confirmed', async () => {
  const world = await visitWorld(modules);
  const id = await world.stay(TODAY, '2026-11-12', { customerId: world.customerId });
  await world.t.run(ctx => ctx.db.patch(id, { status: 'pending', source: 'web' }));
  const visit = visitKey({ kind: 'stay', bookingId: id, date: TODAY });
  const nurse = await world.person('nurse', ['note']);
  expect(await nurse.query(api.visits.pageLink.target, { visit })).toBeNull();
  expect(await nurse.query(api.visits.pageLink.target, { customerId: world.customerId })).toBeNull();
  await world.t.run(ctx => ctx.db.patch(id, { status: 'confirmed' }));
  expect(await nurse.query(api.visits.pageLink.target, { visit })).toEqual({ customerId: world.customerId, name: 'Example Customer' });
});

it('answers nothing while the page is off', async () => {
  const world = await visitWorld(modules);
  const visit = appointmentKey(await world.appointment({ customerId: world.customerId }));
  const nurse = await world.person('nurse', ['note']);
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  await expect(nurse.query(api.visits.pageLink.target, { visit })).rejects.toThrow();
});

it('says a record was erased only to someone who may open it', async () => {
  const world = await visitWorld(modules);
  const stay = await world.stay(TODAY, '2026-11-12', { customerId: world.customerId });
  const nurse = await world.person('nurse', ['note']);
  const everyone = await world.person('everyone', ['note', 'openAll']);
  const customerId = world.customerId;
  const answers = () => Promise.all([world.owner, everyone, nurse].map(person => person.query(api.visits.pageLink.erased, { customerId })));
  expect(await answers()).toEqual([false, false, false]);

  // While the erasing runs the record is closed to everyone but the owner, who sees how far it is.
  await world.t.run(ctx => ctx.db.patch(customerId, { erasingAt: NOON, erasedAt: NOON }));
  expect(await answers()).toEqual([true, false, false]);

  // Afterwards it opens as any other: for the nurse, only while a stay of today is theirs.
  await world.t.run(ctx => ctx.db.patch(customerId, { erasingAt: undefined }));
  expect(await answers()).toEqual([true, true, true]);
  await world.t.run(ctx => ctx.db.patch(stay, { checkIn: '2026-10-01', checkOut: '2026-10-03' }));
  expect(await answers()).toEqual([true, true, false]);
});
