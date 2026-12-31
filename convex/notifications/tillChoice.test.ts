// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it } from 'vitest';
import { api } from '../_generated/api';
import { resortTodayIso } from '../shared/time';
import { closeResort, config, openResort, resort } from '../testing/notifications.test-support';

beforeEach(openResort);
afterEach(closeResort);

const ask = api.notifications.admin.tillPaymentChoice;

it('leaves the till as before while booking messages are off', async () => {
	const world = await resort(undefined);
	const stay = await world.book({});
	expect(await world.admin.query(ask, { bookingIds: [stay], today: resortTodayIso() })).toBeNull();
});

it('starts ticked when the message this payment sends is on and an app reaches the guest, and names the app', async () => {
	const world = await resort({});
	const pending = await world.book({});
	const confirmed = await world.book({ status: 'confirmed' });
	const today = resortTodayIso();
	expect(await world.admin.query(ask, { bookingIds: [pending], today })).toEqual({ on: true, apps: ['email'] });
	// A receipt is off until the owner asks for it.
	expect(await world.admin.query(ask, { bookingIds: [confirmed], today })).toEqual({ on: false, apps: [] });
});

it('says yes for a receipt that is on, never for a stay in the past, and no contact', async () => {
	const world = await resort({ config: config({ receipt: { on: true } }) });
	const confirmed = await world.book({ status: 'confirmed' });
	const today = resortTodayIso();
	expect(await world.admin.query(ask, { bookingIds: [confirmed], today })).toEqual({ on: true, apps: ['email'] });
	expect(await world.admin.query(ask, { bookingIds: [confirmed], today: '2099-01-01' })).toEqual({ on: false, apps: [] });
});
