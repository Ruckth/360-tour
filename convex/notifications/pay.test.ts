// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { resortDateTime } from '../shared/time';
import { closeResort, openResort } from '../testing/notifications.test-support';
import { lineEnv, staffResort } from '../testing/staffNotifications.test-support';

/* What people hear about pay: that it was sent, never how much; and the owner, that a month or a partner run is ready. */

beforeEach(() => { openResort(); lineEnv(); vi.stubEnv('STAFF_PAY_ENABLED', 'true'); });
afterEach(closeResort);

const { months } = api.services.pay, OCT = '2026-10', NOV = '2026-11';
const MINUTE = 60_000;
type Selected = { selfView?: boolean; row?: Parameters<typeof staffResort>[0] };

/** 3 November, 12:00: Mali and Dao have a salary since October, and My pay is open to staff. */
async function payday({ selfView = true, row = {} }: Selected = {}) {
	const world = await staffResort(row), { t, admin } = world;
	const people = { mali: world.staffId as Id<'staff'>, dao: world.otherStaffId as Id<'staff'> };
	/** Opens My pay to staff, or closes it, the way the owner does. */
	const show = async (on: boolean) => {
		const current = await admin.query(api.services.pay.programme.current, {});
		if (!current.enabled) throw new Error('Staff pay is off');
		await admin.mutation(api.services.pay.programme.save, {
			expectedVersion: current.version, expectedInForce: current.inForceVersion, expectedScheduled: current.scheduled.map((row) => row.version), reason: 'My pay for staff',
			programme: { ...current.programme, staffView: { ...current.programme.staffView, selfView: on } },
		});
	};
	if (selfView) await show(true);
	await t.run(async (ctx) => {
		for (const [index, staffId] of Object.values(people).entries()) {
			await ctx.db.patch(staffId, { createdAt: resortDateTime('2026-06-01', '10:00') });
			await ctx.db.insert('staffPayPlans', { staffId, effectiveFrom: '2026-10-01', recordedAt: Date.now(), change: { salary: { kind: 'monthly', amount: 1_234_500 + index } }, source: 'manual', reason: 'Opening terms', status: 'active', actor: 'desk@example.com' });
		}
	});
	await world.choose({});
	const status = async (month = OCT) => { const report = await admin.query(months.report, { month }); if (!report.enabled) throw new Error('Staff pay is off'); return report.status; };
	const close = async (month = OCT) => { await admin.mutation(months.close, { month, expectedRevision: (await status(month)).revision }); };
	const tick = async (who: keyof typeof people, tell = true) => await admin.mutation(months.markPersonPaid, { month: OCT, staffId: people[who], closedAt: (await status()).closedAt!, ...(tell ? { tell } : {}) });
	const untick = (who: keyof typeof people, paidAt: number) => admin.mutation(months.undoPersonPaid, { month: OCT, staffId: people[who], paidAt });
	const all = async (tell = true) => await admin.mutation(months.markPaid, { month: OCT, expectedRevision: (await status()).revision, ...(tell ? { tell } : {}) });
	const wait = (minutes: number) => world.until(Date.now() + minutes * MINUTE, []);
	const telling = () => admin.query(api.notifications.staff.payTelling, { month: OCT });
	/** A sign-in of their own, so that they have an email and can open My pay. */
	const signIn = (who: keyof typeof people) => t.run(async (ctx) => {
		const branch = (await ctx.db.query('branches').first())!._id, name = who, tokenIdentifier = `issuer|${name}`;
		await ctx.db.insert('staffGrants', { email: `${name}@example.com`, tokenIdentifier, role: 'cashier', branchIds: [branch], displayName: null, customerAccess: ['treat', 'noTill'], createdAt: 1, updatedAt: 1, updatedByEmail: 'desk@example.com' });
		await ctx.db.insert('serviceStaffIdentities', { staffId: people[who], tokenIdentifier });
	});
	const heard = () => world.pushes.map(({ to, text }) => `${to} ${text}`);
	return { ...world, people, show, status, close, tick, untick, all, wait, telling, signIn, heard };
}

describe('Tell them their pay was sent', () => {
	it('goes a minute after the tick, to that person only, with the month and no amount', async () => {
		const world = await payday();
		await world.link('mali', 'Umali');
		await world.link('dao', 'Udao');
		await world.close();
		await world.tick('mali');
		await world.wait(1);
		expect(world.pushes).toEqual([]);
		await world.wait(1);
		// No sign-in: nothing to open, so no link.
		expect(world.heard()).toEqual(['Umali Your pay for October was sent.']);
		await world.all();
		await world.wait(3);
		expect(world.heard()).toEqual(['Umali Your pay for October was sent.', 'Udao Your pay for October was sent.']);
		expect(await world.staffJobs()).toEqual(['paysent sent line:sent', 'paysent sent line:sent']);
	});

	it('links to My pay for someone who signs in, on LINE and by email, in their own language', async () => {
		const world = await payday();
		world.line.language = 'th';
		await world.signIn('mali');
		await world.signIn('dao');
		await world.link('mali', 'Umali');
		await world.close();
		await world.all();
		await world.wait(3);
		expect(world.heard()).toEqual(['Umali จ่ายค่าจ้างเดือนตุลาคมให้คุณแล้ว\nhttps://resort.example/my-pay?openExternalBrowser=1']);
		const [mail, ...more] = world.inbox('dao@example.com');
		expect(more).toEqual([]);
		expect(mail!.subject).toBe('Your pay was sent');
		expect(mail!.html).toContain('Your pay for October was sent.');
		expect(mail!.html).toContain('https://resort.example/my-pay"');
		expect(mail!.html).not.toMatch(/฿|THB|12[,.]?345/);
		expect(world.inbox('mali@example.com')).toEqual([]);
	});

	it('says nothing for a tick taken back within the minute, and once for the one that stays', async () => {
		const world = await payday();
		await world.link('mali', 'Umali');
		await world.close();
		const { paidAt } = await world.tick('mali');
		vi.advanceTimersByTime(30_000);
		await world.untick('mali', paidAt);
		await world.wait(5);
		expect(await world.staffJobs()).toEqual([]);
		await world.tick('mali');
		await world.wait(5);
		// The same tick told twice, as a repeated call would: still one message.
		const { paidAt: kept } = await world.t.run(async (ctx) => (await ctx.db.query('payMonthPeople').collect()).find((row) => row.staffId === world.people.mali)!);
		await world.t.mutation(internal.notifications.staff.paySent, { month: OCT, paidAt: kept!, staffIds: [world.people.mali] });
		await world.wait(5);
		expect(world.heard()).toEqual(['Umali Your pay for October was sent.']);
	});

	it('Mark paid taken back for everybody tells nobody', async () => {
		const world = await payday();
		await world.link('mali', 'Umali');
		await world.close();
		const { revision } = await world.all();
		await world.admin.mutation(months.undoPaid, { month: OCT, expectedRevision: revision });
		await world.wait(5);
		expect(await world.staffJobs()).toEqual([]);
	});

	it('waits while maintenance is on, and goes after it', async () => {
		const world = await payday();
		await world.link('mali', 'Umali');
		await world.close();
		await world.tick('mali');
		vi.stubEnv('ARCH_RESET_PAUSED', '1');
		await world.wait(5);
		expect(await world.staffJobs()).toEqual([]);
		vi.stubEnv('ARCH_RESET_PAUSED', '');
		await world.wait(20);
		expect(world.heard()).toEqual(['Umali Your pay for October was sent.']);
	});

	it('without the box nobody is told, also not when the box is ticked for the others later', async () => {
		const world = await payday();
		await world.link('mali', 'Umali');
		await world.link('dao', 'Udao');
		await world.close();
		await world.tick('mali', false);
		await world.wait(5);
		expect(await world.staffJobs()).toEqual([]);
		await world.all();
		await world.wait(5);
		expect(world.heard()).toEqual(['Udao Your pay for October was sent.']);
	});

	it('is there only while My pay is open to staff and messages go out, and names who can’t be told', async () => {
		const world = await payday();
		await world.link('mali', 'Umali');
		expect(await world.telling()).toEqual({ unreached: [] });
		await world.close();
		expect(await world.telling()).toEqual({ unreached: [world.people.dao] });
		// LINE not allowed any more: nobody has another way.
		await world.t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, { config: { ...row.config, allowed: { ...row.config.allowed, line: false } } }); });
		expect((await world.telling())!.unreached.sort()).toEqual(Object.values(world.people).sort());
		vi.stubEnv('STAFF_PAY_ENABLED', '');
		expect(await world.telling()).toBeNull();
		vi.stubEnv('STAFF_PAY_ENABLED', 'true');
		await world.show(false);
		expect(await world.telling()).toBeNull();
		await world.show(true);
		expect(await world.telling()).not.toBeNull();
		await world.t.run(async (ctx) => { await ctx.db.patch((await ctx.db.query('notificationSettings').first())!._id, { on: false }); });
		expect(await world.telling()).toBeNull();
		await expect((await world.staff('manager')).query(api.notifications.staff.payTelling, { month: OCT })).rejects.toThrow();
	});

	it('waits for the morning, and stays unsent when My pay is closed to staff meanwhile', async () => {
		const world = await payday();
		await world.link('mali', 'Umali');
		await world.link('dao', 'Udao');
		await world.close();
		await world.until(resortDateTime('2026-11-03', '22:00'), []);
		await world.tick('mali');
		await world.wait(30);
		expect(world.pushes).toEqual([]);
		await world.until(resortDateTime('2026-11-04', '08:10'), []);
		expect(world.heard()).toEqual(['Umali Your pay for October was sent.']);
		await world.until(resortDateTime('2026-11-04', '22:00'), []);
		await world.tick('dao');
		await world.wait(30);
		await world.show(false);
		await world.until(resortDateTime('2026-11-05', '08:10'), []);
		expect(world.pushes).toHaveLength(1);
		expect(await world.staffJobs()).toEqual(['paysent sent line:sent', 'paysent skipped gone']);
	});
});

describe('A month is ready to close', () => {
	const morning = async (world: Awaited<ReturnType<typeof payday>>, date: string) => {
		await world.until(resortDateTime(date, '09:00'), []);
		await world.t.mutation(internal.notifications.staff.monthEnd, {});
		await world.settle();
		return world.heard();
	};
	const run = (world: Awaited<ReturnType<typeof payday>>, periodTo: string, status: 'closed' | 'carried') => world.t.run(async (ctx) => {
		const changes = { createdAt: 1, updatedAt: 1, updatedByEmail: 'desk@example.com' };
		const campaignId = await ctx.db.insert('marketingCampaigns', { name: 'Partners', source: 'partner', medium: 'link', status: 'active', ...changes });
		const affiliateId = await ctx.db.insert('marketingAffiliates', { campaignId, name: 'Sample Partner', slug: `partner-${periodTo}`, status: 'active', ...changes });
		await ctx.db.insert('affiliateStatements', {
			affiliateId, periodFrom: `${periodTo.slice(0, 8)}01`, periodTo, status, createdAt: 1, revision: 1, commission: 3_000, reversals: 0, carriedIn: 0, gross: 3_000, net: 3_000,
			checks: [], checkedAt: 1, programVersion: 1, minPayout: 0, carryOver: true, payBy: periodTo, lineCount: 1,
		});
	});
	const PAY = 'Uowner November has ended. Check staff pay, then close the month.\nhttps://resort.example/admin/staff/pay?month=2026-11&openExternalBrowser=1';
	const RUN = 'Uowner A partner payout run closed, with sales up to 30 November. It’s ready to pay.\nhttps://resort.example/admin/marketing/affiliates?tab=payouts&openExternalBrowser=1';

	it('is off until an owner is chosen for it', async () => {
		const world = await payday();
		await world.link('owner', 'Uowner');
		expect(await morning(world, '2026-12-01')).toEqual([]);
	});

	it('tells the chosen owner on the 1st, once, about pay and about a partner run', async () => {
		vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
		const world = await payday();
		await world.link('owner', 'Uowner');
		await world.link('mali', 'Umali');
		// Mali was chosen too, but this is the owner's to hear.
		await world.choose({ monthend: ['owner', 'mali'] });
		await run(world, '2026-11-30', 'closed');
		expect((await morning(world, '2026-12-01')).sort()).toEqual([RUN, PAY].sort());
		await world.t.mutation(internal.notifications.staff.monthEnd, {});
		await world.settle();
		expect(world.pushes).toHaveLength(2);
		expect(await morning(world, '2026-12-02')).toHaveLength(2);
	});

	it('has nothing to say of a month closed already, a run that only carried over, or with both switched off', async () => {
		vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
		const world = await payday();
		await world.link('owner', 'Uowner');
		await world.choose({ monthend: ['owner'] });
		await run(world, '2026-11-30', 'carried');
		await world.until(resortDateTime('2026-12-01', '08:00'), []);
		await world.close(NOV);
		expect(await morning(world, '2026-12-01')).toEqual([]);
		await run(world, '2026-12-31', 'closed');
		vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', '');
		vi.stubEnv('STAFF_PAY_ENABLED', '');
		expect(await morning(world, '2027-01-01')).toEqual([]);
		expect(await world.staffJobs()).toEqual([]);
	});
});
