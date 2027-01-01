// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { queueStaffAlert } from '../messaging/model';
import { at, closeResort, day, openResort } from '../testing/notifications.test-support';
import { lineEnv, staffResort } from '../testing/staffNotifications.test-support';
import { seedTestBranch, testGrantVersion } from '../testing/staff.test-support';

beforeEach(() => { openResort(); lineEnv(); vi.stubEnv('STAFF_LINE_USER_ID', 'Ushared'); });
afterEach(closeResort);

type World = Awaited<ReturnType<typeof staffResort>>;
const DESK = 'desk@example.com';
const chat = async (world: World) => {
	await world.t.run(async (ctx) => {
		const sessionId = await ctx.db.insert('conversations', { channel: 'web', visitorId: 'web:sample', lastSeenAt: Date.now(), createdAt: Date.now(), messageCount: 0, visitorName: 'Sample Guest' });
		await queueStaffAlert(ctx, sessionId, 'My back hurts, call +66 81 000 0099');
	});
	await world.settle();
};
/** A new direct stay, confirmed at the desk. */
const newStay = async (world: World) => {
	const stay = await world.book({ guestName: 'Emma Sample' });
	await world.confirm(stay);
	return stay;
};

describe('off, staff get exactly what they always got', () => {
	/** Everything sent to the owner and the shared staff LINE. */
	const staffSide = async (row: Parameters<typeof staffResort>[0], prepare?: (world: World) => Promise<void>) => {
		const world = await staffResort(row);
		await prepare?.(world);
		await newStay(world);
		await chat(world);
		await world.desk(2, '14:00');
		await world.later();
		const fetched = vi.mocked(globalThis.fetch).mock.calls
			.map(([url, init]) => ({ url: String(url), body: String(init?.body ?? '') }))
			.filter(({ url, body }) => url.includes('/push') || body.includes('owner@example.com'))
			.map(({ url, body }) => `${url} ${body.replace(/sessionId=[^&"\\]+|session=[^&"\\<]+/g, 'session=<id>').replace(/bookingId=[^&"\\<]+|booking=[^&"\\<]+/g, 'booking=<id>')}`);
		return { fetched, jobs: await world.staffJobs() };
	};
	const chooseButOff = async (world: World) => {
		await world.link('owner', 'Uowner');
		await world.choose({});
		await world.t.run(async (ctx) => {
			const row = (await ctx.db.query('notificationSettings').first())!;
			const messages = { ...row.config.messages };
			for (const id of ['newb', 'help', 'transfer', 'approval', 'smoved', 'tomorrow'] as const) messages[id] = { ...messages[id], on: false, people: [world.refs.owner, world.refs.mali] };
			await ctx.db.patch(row._id, { config: { ...row.config, messages } });
		});
	};

	it('with no row, with sending off, and with the staff messages off', async () => {
		const plain = await staffSide(undefined);
		expect(plain.fetched.filter((line) => line.includes('New Booking'))).toHaveLength(1);
		expect(plain.fetched.filter((line) => line.includes('Guest needs help'))).toHaveLength(2);
		closeResort(); openResort(); lineEnv(); vi.stubEnv('STAFF_LINE_USER_ID', 'Ushared');
		const stopped = await staffSide({ on: false }, chooseButOff);
		closeResort(); openResort(); lineEnv(); vi.stubEnv('STAFF_LINE_USER_ID', 'Ushared');
		const on = await staffSide({}, chooseButOff);
		expect([plain.jobs, stopped.jobs, on.jobs]).toEqual([[], [], []]);
		expect(stopped.fetched).toEqual(plain.fetched);
		expect(on.fetched).toEqual(plain.fetched);
	}, 60_000);
});

describe('a chat app set to staff only', () => {
	it('tells the chosen people when a chat starts to wait, once, and nobody while notifications are off', async () => {
		for (const [row, jobs] of [[{ on: false }, 0], [{}, 1]] as const) {
			const world = await staffResort(row);
			await world.link('mali', 'Umali');
			await world.choose({ help: ['mali'] });
			if (row.on === false) await world.t.run(async (ctx) => { const settings = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(settings._id, { on: false }); });
			await world.admin.mutation(api.settings.settings.setChannelAi, { channel: 'line', ai: false });
			await world.says('Uguest', 'Is there a gym?');
			await world.says('Uguest', 'And a sauna?');
			expect((await world.staffJobs()).length).toBe(jobs);
			closeResort(); openResort(); lineEnv(); vi.stubEnv('STAFF_LINE_USER_ID', 'Ushared');
		}
	}, 60_000);
});

describe('Link LINE', () => {
	it('a code links one chat once, is answered once, and is neither chat nor stored', async () => {
		const world = await staffResort({}), { says, code, links, replies, refs, t } = world;
		const [, staffId] = refs.mali.split(':');
		const text = await code('staff', staffId);
		expect(text).toMatch(/^LINK-[A-Z2-9]{10}$/);
		await says('Umali', text, { key: 'e1' });
		// The provider delivers it again.
		await says('Umali', text, { key: 'e1' });
		expect((await links()).map((row) => [row.ownerType, row.ownerId, row.lineUserId])).toEqual([['staff', staffId, 'Umali']]);
		expect(replies.map((reply) => reply.text)).toEqual([expect.stringContaining('Done.')]);
		await says('Uother', text, { key: 'e2' });
		expect(await links()).toHaveLength(1);
		expect(replies[1].text).toContain('doesn’t work');
		const kept = await t.run(async (ctx) => ({ chats: await ctx.db.query('conversations').collect(), lines: await ctx.db.query('messages').collect(), events: await ctx.db.query('channelEvents').collect(), codes: await ctx.db.query('lineLinkCodes').collect() }));
		expect([kept.chats, kept.lines]).toEqual([[], []]);
		expect(JSON.stringify([kept.events, kept.codes])).not.toContain(text.slice(5));
	});

	it('two chats sending one code at once: exactly one links', async () => {
		const world = await staffResort({}), { t, code, links, refs, settle, replies } = world;
		const text = await code('staff', refs.mali.split(':')[1]);
		await Promise.all(['Ua', 'Ub'].map((user) => t.mutation(internal.messaging.ingress.accept, {
			channel: 'line', events: [{ eventKey: `k-${user}`, eventType: 'message', recipient: user, replyToken: `r-${user}`, messageText: text, sourceType: 'user' }],
		})));
		await settle();
		expect(await links()).toHaveLength(1);
		expect(replies.map((reply) => reply.text.split('\n')[0]).sort()).toEqual(['Done. Work messages will come to this chat.', 'This code doesn’t work. Check it, or get a new one where you got this one.']);
	});

	it('an old code, a wrong one and a replaced one never link; another app does nothing', async () => {
		const world = await staffResort({}), { says, code, links, refs, replies } = world;
		const id = refs.mali.split(':')[1];
		const first = await code('staff', id), second = await code('staff', id);
		await says('Ua', first);
		await says('Ua', 'LINK-ABCDEFGHJK');
		expect([await links(), replies.length]).toEqual([[], 2]);
		await world.until(Date.now() + 24 * 3_600_000, []);
		await says('Ua', second);
		expect(await links()).toEqual([]);
		// In another chat app it is an ordinary message: nobody is linked and no answer about codes goes.
		const third = await code('staff', id), answers = replies.length;
		await world.t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: [{ eventKey: 'wa', eventType: 'message', recipient: '66810000009', messageText: third, sourceType: 'user' }] });
		expect([await links(), replies.length]).toEqual([[], answers]);
	});

	it('a code is for the person it was made for, and unlink or a new chat ends the old one', async () => {
		const world = await staffResort({}), { link, links, admin, refs } = world;
		await link('mali', 'Umali');
		await link('dao', 'Udao');
		await link('mali', 'Unewphone');
		expect((await links()).map((row) => `${row.ownerId === refs.mali.split(':')[1] ? 'mali' : 'dao'} ${row.lineUserId}`).sort()).toEqual(['dao Udao', 'mali Unewphone']);
		await admin.mutation(api.notifications.lineLinks.unlink, { ownerType: 'staff', ownerId: refs.mali.split(':')[1] });
		expect((await links()).map((row) => row.lineUserId)).toEqual(['Udao']);
	});

	it('only people who manage the team make codes or unlink', async () => {
		const world = await staffResort({}), manager = await world.staff('manager'), cashier = await world.staff('cashier');
		const args = { ownerType: 'staff' as const, ownerId: world.refs.mali.split(':')[1] };
		for (const who of [manager, cashier, world.t]) {
			await expect(who.mutation(api.notifications.lineLinks.create, args)).rejects.toThrow();
			await expect(who.mutation(api.notifications.lineLinks.unlink, args)).rejects.toThrow();
			await expect(who.query(api.notifications.lineLinks.status, args)).rejects.toThrow();
			await expect(who.query(api.notifications.staff.choices, {})).rejects.toThrow();
			await expect(who.query(api.notifications.staff.failed, {})).rejects.toThrow();
		}
		expect((await world.admin.query(api.notifications.staff.choices, {})).map((one) => one.name)).toContain('Mali Sample');
	});
});

describe('a guest needs help', () => {
	const asks = async (world: World, visitorName: string | undefined, question: string) => {
		await world.t.run(async (ctx) => {
			const sessionId = await ctx.db.insert('conversations', { channel: 'web', visitorId: 'web:help', lastSeenAt: Date.now(), createdAt: Date.now(), messageCount: 1, ...(visitorName ? { visitorName } : {}) });
			const messageId = await ctx.db.insert('messages', { sessionId, role: 'user', content: question, timestamp: Date.now() });
			await ctx.db.patch(sessionId, { latestGuestMessageId: messageId });
			await queueStaffAlert(ctx, sessionId, question, messageId);
		});
		await world.settle();
	};

	it('names the guest and the subject, never their words, by every road out', async () => {
		const world = await staffResort({}), { link, choose, pushes } = world;
		await link('mali', 'Umali');
		await choose({ help: ['mali'] });
		await asks(world, 'Emma Sample', 'Can I book a massage? I am pregnant. Call 081/234/4821 or write emma@example.com');
		expect(pushes.find((push) => push.to === 'Umali')!.text).toContain('Emma asks about a massage.');
		const out = vi.mocked(globalThis.fetch).mock.calls.map(([, init]) => String(init?.body ?? '')).join('\n');
		for (const part of ['pregnant', '4821', 'emma@', 'Can I']) expect(out).not.toContain(part);
	});

	it('says so plainly for a guest with no name', async () => {
		const world = await staffResort({}), { link, choose, pushes } = world;
		await link('mali', 'Umali');
		await choose({ help: ['mali'] });
		await asks(world, undefined, 'Is the pool heated?');
		expect(pushes.find((push) => push.to === 'Umali')!.text).toContain('A guest needs help in the chat.');
		expect(pushes.find((push) => push.to === 'Umali')!.text).not.toContain('pool');
	});
});

describe('new booking', () => {
	it('goes to the chosen people instead of the owner’s email, without phone, email or money', async () => {
		const world = await staffResort({}), { link, choose, pushes, staffJobs, ownerMails } = world;
		await link('owner', 'Uowner');
		await choose({ newb: ['owner'] });
		await newStay(world);
		await world.later();
		expect(await staffJobs()).toEqual(['newb sent line:sent']);
		expect(pushes).toHaveLength(1);
		expect(pushes[0]).toMatchObject({ to: 'Uowner', key: expect.stringMatching(/^[0-9a-f-]{36}$/) });
		// How many are coming and whether they paid, in words: no amount.
		expect(pushes[0].text).toContain('New booking: Emma, Villa Sample, Fri, Nov 13, 2026 to Mon, Nov 16, 2026. 2 guests, not paid.');
		expect(pushes[0].text).toContain('/admin/hotel?booking=');
		for (const part of ['+66', '@', '฿', 'Sample Guest']) expect(pushes[0].text).not.toContain(part);
		expect(await ownerMails()).toBe(0);
		expect(await world.t.run((ctx) => ctx.db.query('staffSends').collect())).toEqual([]);
	});

	it('keeps the owner’s email when nobody chosen can be reached', async () => {
		const world = await staffResort({});
		await world.choose({ newb: ['mali'] });
		await newStay(world);
		await world.later();
		expect([await world.staffJobs(), await world.ownerMails()]).toEqual([[], 1]);
	});

	it('keeps LINE’s retry key when an answer is lost, and takes “already accepted” as sent', async () => {
		const world = await staffResort({}), { link, choose, line, pushes } = world;
		await link('mali', 'Umali');
		await choose({ newb: ['mali'] });
		line.does = 'down';
		await newStay(world);
		line.does = 'taken';
		await world.later();
		expect(pushes).toHaveLength(2);
		expect(pushes[1].key).toBe(pushes[0].key);
		expect(await world.staffJobs()).toEqual(['newb sent line:sent']);
	});

	it('falls back to the owner’s email when LINE refuses and the person has no other app', async () => {
		const world = await staffResort({}), { link, choose, line } = world;
		await link('mali', 'Umali');
		await choose({ newb: ['mali'] });
		line.does = 'refuse';
		await newStay(world);
		await world.later();
		expect([await world.staffJobs(), await world.ownerMails()]).toEqual([['newb failed line:refused email:no_address'], 1]);
	});

	it('LINE down: four tries with one key, then email for who has it', async () => {
		const world = await staffResort({}), { link, choose, line, pushes, inbox } = world;
		await link('owner', 'Uowner');
		await choose({ newb: ['owner'] });
		line.does = 'down';
		await newStay(world);
		await world.later(60);
		expect([pushes.length, new Set(pushes.map((push) => push.key)).size]).toEqual([4, 1]);
		expect(await world.staffJobs()).toEqual(['newb sent line:no_answer email:sent']);
		expect(inbox(DESK).map((mail) => mail.subject)).toEqual(['New booking']);
	});

	it('both apps every time', async () => {
		const world = await staffResort({}), { link, choose, pushes, inbox } = world;
		await link('owner', 'Uowner');
		await choose({ newb: ['owner'] }, { usual: { guest: { order: ['whatsapp', 'email', 'line'], use: { whatsapp: 'turn', email: 'turn', line: 'turn' } }, staff: { order: ['line', 'email', 'whatsapp'], use: { line: 'every', email: 'every', whatsapp: 'every' } } } });
		await newStay(world);
		await world.later();
		expect([pushes.length, inbox(DESK).length]).toEqual([1, 1]);
	});

	it('when the free messages run low, everyday messages go by email and help still by LINE', async () => {
		const world = await staffResort({}), { link, choose, line, pushes, inbox } = world;
		await link('owner', 'Uowner');
		await choose({ newb: ['owner'], help: ['owner'] });
		line.quotaUsed = 280;
		await newStay(world);
		await world.later();
		expect([pushes.length, inbox(DESK).length]).toEqual([0, 1]);
		await chat(world);
		await world.later();
		expect(pushes.filter((push) => push.to === 'Uowner')).toHaveLength(1);
		expect(await world.staffJobs()).toEqual(['newb sent line:quota_low email:sent', 'help sent line:sent']);
	});

	it('one person chosen as team member and as therapist gets one', async () => {
		const world = await staffResort({}), { link, choose, pushes, admin, refs } = world;
		await admin.mutation(api.services.intake.setFulfillmentAccount, { staffId: refs.mali.split(':')[1] as never, email: DESK });
		await link('owner', 'Uboth');
		await choose({ newb: ['owner', 'mali'] });
		await newStay(world);
		await world.later();
		expect(pushes).toHaveLength(1);
	});

	it('at night it waits for the morning; help goes at once; a pause holds neither', async () => {
		const world = await staffResort({}), { link, choose, pushes } = world;
		await link('mali', 'Umali');
		await choose({ newb: ['mali'], help: ['mali'] });
		await world.until(at(0, '23:00'), []);
		await world.t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, { paused: { at: Date.now(), by: DESK } }); });
		await newStay(world);
		await chat(world);
		await world.settle();
		const toMali = () => pushes.filter((push) => push.to === 'Umali').map((push) => push.text.split('\n')[0]);
		expect(toMali()).toEqual(['Sample needs help in the chat.']);
		await world.until(at(1, '08:30'), [8]);
		expect(toMali()).toHaveLength(2);
	});

	it('stopping while it waits sends the owner’s email', async () => {
		const world = await staffResort({}), { link, choose, pushes } = world;
		await link('owner', 'Uowner');
		await choose({ newb: ['owner'] });
		await world.until(at(0, '23:00'), []);
		await newStay(world);
		await world.stop();
		await world.until(at(1, '09:00'), [8]);
		expect([pushes.length, await world.ownerMails()]).toEqual([0, 1]);
	});

	it('help adds the chosen people and leaves today’s alert alone, also with LINE down', async () => {
		const world = await staffResort({}), { link, choose, line, pushes } = world;
		await link('mali', 'Umali');
		await choose({ help: ['mali'] });
		line.does = 'down';
		await chat(world);
		await world.later();
		expect(pushes.filter((push) => push.to === 'Ushared')).toHaveLength(1);
		const mine = pushes.filter((push) => push.to === 'Umali');
		for (const push of mine) for (const part of ['+66', 'back hurts']) expect(push.text).not.toContain(part);
		expect(mine.length).toBeGreaterThan(0);
	});

	it('a person who left gets nothing: unlinked, archived or access removed, also while it waited', async () => {
		const world = await staffResort({}), { link, choose, pushes, admin, refs } = world;
		const manager = await world.staff('manager');
		const grant = await world.t.run(async (ctx) => (await ctx.db.query('staffGrants').collect()).find((row) => row.email === 'manager@example.com')!);
		await admin.mutation(api.notifications.lineLinks.create, { ownerType: 'staffGrant', ownerId: grant._id });
		await link('mali', 'Umali');
		await link('dao', 'Udao');
		await choose({ newb: ['mali', 'dao'] });
		await world.until(at(0, '23:00'), []);
		await newStay(world);
		await admin.mutation(api.notifications.lineLinks.unlink, { ownerType: 'staff', ownerId: refs.mali.split(':')[1] });
		await world.t.run((ctx) => ctx.db.patch(refs.dao.split(':')[1] as never, { status: 'archived' }));
		await world.until(at(1, '08:30'), [8]);
		expect(pushes).toEqual([]);
		expect(await world.ownerMails()).toBe(1);
		await admin.mutation(api.auth.staffAccess.setGrant, { email: 'manager@example.com', role: null, branchIds: [], expectedGrant: await testGrantVersion(admin, 'manager@example.com') });
		await world.settle();
		expect(await world.t.run(async (ctx) => (await ctx.db.query('lineLinkCodes').collect()).filter((row) => row.ownerId === grant._id))).toEqual([]);
		expect(manager).toBeDefined();
	});
});

describe('your appointment changed', () => {
	const told = async () => {
		const world = await staffResort({});
		await world.link('mali', 'Umali');
		await world.link('dao', 'Udao');
		await world.choose({ smoved: ['mali', 'dao'] });
		const heard = () => world.pushes.splice(0).map((push) => `${push.to} ${push.text.split('\n')[0]}`).sort();
		return { ...world, heard };
	};

	it('new, moved and cancelled', async () => {
		const world = await told(), { desk, move, cancel, later, heard } = world;
		const id = await desk(2, '14:00', { guestName: 'Emma Sample' });
		await later(5);
		expect(heard()).toEqual(['Umali New for you: Thai massage with Emma, Thu, Nov 5, 2026 14:00, 60 min.']);
		await move(id, 2, '16:00');
		await later(5);
		expect(heard()).toEqual(['Umali Thai massage with Emma moved from Thu, Nov 5, 2026 14:00 to Thu, Nov 5, 2026 16:00, 60 min.']);
		await cancel(id);
		await later(5);
		expect(heard()).toEqual(['Umali Cancelled: Thai massage with Emma, Thu, Nov 5, 2026 16:00, 60 min.']);
	});

	it('says how long and at which villa, and links to what that person may open', async () => {
		const world = await told(), { desk, later, pushes, staffId, otherStaffId, t } = world;
		const stay = await world.book({ status: 'confirmed', checkIn: day(1), checkOut: day(4) });
		// Mali signs in as a therapist who only hands over visits; Dao has no sign-in.
		await t.run(async (ctx) => {
			const branchId = await seedTestBranch(ctx);
			await ctx.db.insert('staffGrants', { email: 'mali@example.com', tokenIdentifier: 'issuer|mali', role: 'cashier', branchIds: [branchId], displayName: 'Mali', customerAccess: ['treat'], createdAt: 1, updatedAt: 1, updatedByEmail: 'desk@example.com' });
			await ctx.db.insert('serviceStaffIdentities', { staffId, tokenIdentifier: 'issuer|mali' });
		});
		const id = await desk(2, '14:00', { guestName: 'Emma Sample', bookingId: stay });
		await desk(2, '16:00', { guestName: 'Olga Sample', staffId: otherStaffId });
		await later(5);
		const said = (to: string) => pushes.find((push) => push.to === to)!.text.split('\n');
		expect(said('Umali')).toEqual(['New for you: Thai massage with Emma, Thu, Nov 5, 2026 14:00, 60 min, Villa Sample.', `https://resort.example/service-fulfillment/${id}?openExternalBrowser=1`]);
		// Nothing they could open: no link at all.
		expect(said('Udao')).toEqual(['New for you: Thai massage with Olga, Thu, Nov 5, 2026 16:00, 60 min.']);
	});

	it('someone who runs the desk gets the calendar', async () => {
		const world = await told(), { desk, later, pushes } = world;
		await world.link('owner', 'Uowner');
		await world.choose({ newb: ['owner'] });
		const id = await desk(2, '14:00');
		await later(5);
		expect(pushes.find((push) => push.to === 'Uowner')!.text).toContain(`https://resort.example/admin/staff/calendar?appointment=${id}&date=2026-11-05&openExternalBrowser=1`);
	});

	it('given to somebody else: the old one hears nothing new about the guest, the new one gets it as new', async () => {
		const world = await told(), { desk, move, later, heard, otherStaffId, admin, appointmentRevision } = world;
		const id = await desk(2, '14:00', { guestName: 'Emma Sample' });
		await later(5);
		heard();
		await admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, { appointmentId: id, expectedRevision: await appointmentRevision(id), guestName: 'Olga Sample', guestPhone: '+66810000002' });
		await move(id, 2, '15:00', otherStaffId);
		await later(5);
		expect(heard()).toEqual(['Udao New for you: Thai massage with Olga, Thu, Nov 5, 2026 15:00, 60 min.', 'Umali Thai massage, Thu, Nov 5, 2026 14:00, is no longer yours.']);
	});

	it('changes overnight are one message about how things are in the morning; back again is none', async () => {
		const world = await told(), { desk, move, cancel, until, heard, later } = world;
		const id = await desk(2, '14:00'), other = await desk(3, '14:00');
		await later(5);
		heard();
		await world.until(at(0, '23:00'), []);
		await move(id, 2, '15:00');
		await move(id, 2, '17:00');
		await move(other, 3, '15:00');
		await move(other, 3, '14:00');
		const fresh = await desk(4, '10:00');
		await cancel(fresh);
		expect(heard()).toEqual([]);
		await until(at(1, '08:30'), [8]);
		expect(heard()).toEqual(['Umali Thai massage with Sample moved from Thu, Nov 5, 2026 14:00 to Thu, Nov 5, 2026 17:00, 60 min.']);
	});

	it('goes in their LINE’s Thai', async () => {
		const world = await staffResort({});
		world.line.language = 'th';
		await world.link('mali', 'Umali');
		await world.choose({ smoved: ['mali'] });
		await world.desk(2, '14:00');
		await world.later(5);
		expect(world.pushes[0].text).toContain('งานใหม่ของคุณ');
	});

	it('a booking the therapist hears as new isn’t told twice', async () => {
		const world = await told();
		await world.choose({ smoved: ['mali'], newb: ['mali', 'dao'] });
		await world.desk(2, '14:00');
		await world.later(5);
		expect(world.heard().map((line) => line.split(' ').slice(0, 2).join(' '))).toEqual(['Udao New', 'Umali New']);
		expect((await world.staffJobs()).map((job) => job.split(' ')[0]).sort()).toEqual(['newb', 'smoved']);
	});
});

describe('your work tomorrow', () => {
	const evening = async () => {
		const world = await staffResort({});
		await world.link('mali', 'Umali');
		await world.link('dao', 'Udao');
		await world.choose({ tomorrow: ['mali', 'dao'] });
		const to18 = async () => { await world.until(at(0, '18:00'), []); await world.tick(); await world.later(15); await world.tick(); };
		return { ...world, to18 };
	};

	it('at 18:00 to who works and has somebody, once', async () => {
		const world = await evening();
		await world.desk(1, '10:00', { guestName: 'Lukas Sample' });
		await world.desk(1, '14:00', { guestName: 'Emma Sample' });
		await world.to18();
		expect(world.pushes.map((push) => `${push.to} ${push.text.split('\n').slice(0, 3).join(' | ')}`)).toEqual(['Umali Your work tomorrow: | 10:00 Thai massage, Lukas, 60 min | 14:00 Thai massage, Emma, 60 min']);
		await world.choose({ tomorrow: ['mali', 'dao'] });
		// Moved to 19:00 the way the settings page saves it: the time keeps its id, and the day is not told twice.
		const current = await world.admin.query(api.notifications.settings.get, {});
		const moved = structuredClone(current.config), [time] = moved.messages.tomorrow!.times!;
		moved.messages.tomorrow!.times = [{ ...time!, at: '19:00' }];
		await world.admin.mutation(api.notifications.settings.save, { expectedRevision: current.revision, config: moved });
		expect((await world.admin.query(api.notifications.settings.get, {})).config.messages.tomorrow!.times).toMatchObject([{ id: time!.id, at: '19:00' }]);
		await world.until(at(0, '19:30'), []);
		await world.tick();
		expect(world.pushes).toHaveLength(1);
	});

	it('not before a day off', async () => {
		const world = await evening();
		await world.desk(1, '10:00');
		await world.off(1);
		await world.to18();
		expect([world.pushes, await world.staffJobs()]).toEqual([[], []]);
	});

	const setTime = (world: World, time: string) => world.t.run(async (ctx) => {
		const row = (await ctx.db.query('notificationSettings').first())!;
		row.config.messages.tomorrow!.times = [{ id: 'evening', n: 0, unit: 'day', at: time }];
		await ctx.db.patch(row._id, { config: row.config });
	});

	it('a time shortly before the quiet hours is not lost to a tick just inside them', async () => {
		const world = await evening();
		await setTime(world, '20:55');
		await world.desk(1, '10:00');
		await world.until(at(0, '21:00'), []);
		await world.tick();
		await world.later(5);
		expect(world.pushes.map((push) => push.to)).toEqual(['Umali']);
	});

	it('is made only soon after its time: a later booking is told once, as new', async () => {
		const world = await evening();
		await world.choose({ tomorrow: ['mali'], smoved: ['mali'] });
		await world.until(at(0, '19:00'), []);
		await world.desk(1, '10:00');
		await world.later(5);
		await world.tick();
		await world.later(5);
		expect(world.pushes.map((push) => push.text.split(/[:\n]/)[0])).toEqual(['New for you']);
	});

	it('not when there is nothing, and not before 18:00', async () => {
		const world = await evening();
		await world.until(at(0, '17:00'), []);
		await world.tick();
		await world.desk(2, '10:00');
		await world.to18();
		expect(world.pushes).toEqual([]);
		expect(day(1)).toBeDefined();
	});
});

describe('one person, one LINE', () => {
	const setUp = async () => {
		const world = await staffResort({});
		const [, staffId] = world.refs.mali.split(':'), [, grantId] = world.refs.owner.split(':');
		const connect = () => world.admin.mutation(api.services.intake.setFulfillmentAccount, { staffId: staffId as never, email: DESK });
		const records = [{ ownerType: 'staff' as const, ownerId: staffId }, { ownerType: 'staffGrant' as const, ownerId: grantId }];
		const linked = async () => (await Promise.all(records.map((args) => world.admin.query(api.notifications.lineLinks.status, args)))).map((status) => status.linkedAt !== null);
		return { ...world, connect, records, linked };
	};

	it('a new link made on the other page replaces the old one, and Unlink on either stops both', async () => {
		const world = await setUp();
		await world.connect();
		await world.link('mali', 'Uold');
		expect(await world.linked()).toEqual([true, true]);
		await world.link('owner', 'Unew');
		expect((await world.links()).map((row) => row.lineUserId)).toEqual(['Unew']);
		await world.choose({ newb: ['mali'] });
		await newStay(world);
		await world.later();
		expect(world.pushes.map((push) => push.to)).toEqual(['Unew']);
		await world.admin.mutation(api.notifications.lineLinks.unlink, world.records[1]);
		expect([await world.links(), await world.linked()]).toEqual([[], [false, false]]);
	});

	it('records connected later: the newest link is the one, and Unlink ends both', async () => {
		const world = await setUp();
		await world.link('owner', 'Uold');
		await world.until(Date.now() + 60_000, []);
		await world.link('mali', 'Unew');
		await world.connect();
		await world.choose({ newb: ['owner'] });
		await newStay(world);
		await world.later();
		expect(world.pushes.map((push) => push.to)).toEqual(['Unew']);
		await world.admin.mutation(api.notifications.lineLinks.unlink, world.records[0]);
		expect(await world.links()).toEqual([]);
	});

	it('two therapists on one chat each get their own work, and one “new booking”', async () => {
		const world = await staffResort({});
		await world.link('mali', 'Ushare2');
		await world.link('dao', 'Ushare2');
		await world.choose({ tomorrow: ['mali', 'dao'], newb: ['mali', 'dao'] });
		await world.desk(1, '10:00', { guestName: 'Lukas Sample' });
		await world.desk(1, '14:00', { guestName: 'Emma Sample', staffId: world.otherStaffId });
		await world.later(5);
		expect(world.pushes.splice(0).filter((push) => push.text.startsWith('New'))).toHaveLength(2);
		await world.until(at(0, '18:00'), []);
		await world.tick();
		await world.later(15);
		expect(world.pushes.map((push) => push.text.split('\n')[1]).sort()).toEqual(['10:00 Thai massage, Lukas, 60 min', '14:00 Thai massage, Emma, 60 min']);
		world.pushes.length = 0;
		await newStay(world);
		await world.later(5);
		expect(world.pushes).toHaveLength(1);
	});
});

describe('the owner’s email', () => {
	it('stays when nobody chosen stands for that inbox', async () => {
		const world = await staffResort({});
		await world.link('mali', 'Umali');
		await world.choose({ newb: ['mali'] });
		await newStay(world);
		await world.later();
		expect([await world.staffJobs(), await world.ownerMails()]).toEqual([['newb sent line:sent'], 1]);
	});

	it.each([
		['refuses it', 422, 'newb failed line:not_linked email:refused'],
		['stays down', 500, 'newb unsure line:not_linked email:no_answer'],
		['is too busy', 429, 'newb unsure line:not_linked email:no_answer'],
	])('goes after all when the provider %s, and the list says who was missed', async (_, status, job) => {
		const world = await staffResort({});
		await world.choose({ newb: ['owner'] });
		world.resend.status = status;
		await newStay(world);
		await world.later(60);
		expect((await world.staffJobs())[0]).toContain(job);
		expect(await world.ownerMails()).toBe(1);
		const failed = await world.admin.query(api.notifications.staff.failed, {});
		expect(failed.map((row) => [row.message, row.state, row.tries.map((item) => item.app)])).toEqual([['newb', job.split(' ')[1], ['line', 'email']]]);
		// Codes only: no words of the message.
		expect(JSON.stringify(failed)).not.toContain('Villa');
	});

});

describe('a chosen person whose own address is the owner’s inbox', () => {
	const inboxResort = async ({ linked = true } = {}) => {
		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', DESK);
		const world = await staffResort({});
		if (linked) await world.link('owner', 'Uowner');
		await world.choose({ newb: ['owner'] });
		/** The owner's row on the booking. */
		const row = async (bookingId: Awaited<ReturnType<typeof newStay>>) => (await world.admin.query(api.bookings.admin.getForAdmin, { bookingId }))!.confirmationDeliveries.find((item) => item.recipient === 'owner')?.status;
		/** Emails to that inbox written for staff. */
		const staffMails = () => world.inbox(DESK).filter((mail) => mail.subject === 'New booking').length;
		return { ...world, row, staffMails };
	};

	it('without LINE gets today’s owner email and no staff message', async () => {
		const world = await inboxResort({ linked: false });
		await newStay(world);
		await world.later();
		expect([await world.staffJobs(), await world.ownerMails(), world.staffMails()]).toEqual([[], 1, 0]);
	});

	it.each([422, 500])('and keeps that email, with its row on the booking, when the provider answers %i', async (status) => {
		const world = await inboxResort({ linked: false });
		world.resend.status = status;
		const stay = await newStay(world);
		await world.later(10);
		expect(await world.ownerMails()).toBe(1);
		expect(await world.row(stay)).toBeDefined();
	});

	it('with LINE hears there and gets no email', async () => {
		const world = await inboxResort();
		const stay = await newStay(world);
		await world.later();
		expect([await world.staffJobs(), await world.ownerMails(), world.staffMails()]).toEqual([['newb sent line:sent'], 0, 0]);
		expect(await world.row(stay)).toBeUndefined();
	});

	it.each(['refuse', 'down'] as const)('gets the owner email when LINE doesn’t get there (%s)', async (does) => {
		const world = await inboxResort();
		world.line.does = does;
		await newStay(world);
		await world.later(60);
		expect([await world.ownerMails(), world.staffMails()]).toEqual([1, 0]);
		// Not missed: the booking shows that email.
		expect(await world.admin.query(api.notifications.staff.failed, {})).toEqual([]);
	});

	it('shows the row as on its way while the LINE message waits for the morning', async () => {
		const world = await inboxResort();
		await world.until(at(0, '22:00'), []);
		const stay = await newStay(world);
		await world.later(5);
		expect([await world.row(stay), await world.ownerMails()]).toEqual(['queued', 0]);
	});

	it('gets the email at once, and LINE too, when both go every time', async () => {
		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', DESK);
		const world = await staffResort({});
		await world.link('owner', 'Uowner');
		await world.choose({ newb: ['owner'] }, { usual: { guest: { order: ['whatsapp', 'email', 'line'], use: { whatsapp: 'turn', email: 'turn', line: 'turn' } }, staff: { order: ['line', 'email', 'whatsapp'], use: { line: 'every', email: 'every', whatsapp: 'every' } } } });
		await newStay(world);
		await world.later();
		expect([world.pushes.length, await world.ownerMails(), world.inbox(DESK).filter((mail) => mail.subject === 'New booking').length]).toEqual([1, 1, 0]);
	});
});

it('a staff message that doesn’t arrive is never put on the list of guests to contact', async () => {
	const world = await staffResort({});
	// Somebody with an email on record: the kind of person staff would be asked to call, were they a guest.
	await world.link('owner', 'Uowner');
	await world.choose({ help: ['owner'] });
	world.line.does = 'refuse';
	world.resend.status = 422;
	await chat(world);
	await world.later();
	const jobs = await world.t.run((ctx) => ctx.db.query('notificationJobs').collect());
	expect(jobs.map((job) => [job.audience, job.state, job.contactAt])).toEqual([['staff', 'failed', undefined]]);
});

it('a retry goes on under its key even when the free messages have run low meanwhile', async () => {
	const world = await staffResort({});
	await world.link('owner', 'Uowner');
	await world.choose({ newb: ['owner'] });
	world.line.does = 'down';
	await newStay(world);
	world.line.quotaUsed = 299;
	world.line.does = 'taken';
	await world.later();
	expect([world.pushes.length, await world.staffJobs()]).toEqual([2, ['newb sent line:sent']]);
});

describe('at night, news that cannot wait', () => {
	const night = async () => {
		const world = await staffResort({});
		await world.link('mali', 'Umali');
		await world.link('owner', 'Uowner');
		await world.choose({ smoved: ['mali'], newb: ['owner'] });
		const heard = () => world.pushes.splice(0).map((push) => `${push.to} ${push.text.split('\n')[0]}`).sort();
		return { ...world, heard };
	};

	it('booked for early tomorrow: the therapist and the owner hear at once', async () => {
		const world = await night();
		await world.until(at(0, '22:00'), []);
		await world.desk(1, '07:00');
		await world.later(5);
		expect(world.heard().map((line) => line.split(' ').slice(0, 2).join(' '))).toEqual(['Umali New', 'Uowner New']);
	});

	it.each([['cancelled', 1, 'Umali Cancelled:'], ['moved there from next week', 7, 'Umali Thai massage']] as const)('%s', async (_, from, words) => {
		const world = await night();
		const id = await world.desk(from, '07:00');
		await world.later(5);
		world.heard();
		await world.until(at(0, '22:00'), []);
		if (from === 1) await world.cancel(id);
		else await world.move(id, 1, '07:00');
		await world.later(5);
		expect(world.heard().filter((line) => line.startsWith('Umali')).map((line) => line.startsWith(words))).toEqual([true]);
	});
});

it('“your work tomorrow” has one time, outside the quiet hours', async () => {
	const world = await staffResort({});
	await world.choose({ tomorrow: ['mali'] });
	const current = await world.admin.query(api.notifications.settings.get, {});
	const save = (...times: string[]) => {
		const settings = structuredClone(current.config);
		settings.messages.tomorrow!.times = times.map((time, index) => ({ id: `time${index}`, n: 0, unit: 'day' as const, at: time }));
		return world.admin.mutation(api.notifications.settings.save, { expectedRevision: current.revision, config: settings });
	};
	await expect(save('21:30')).rejects.toThrow('outside the quiet hours');
	await expect(save('18:00', '19:00')).rejects.toThrow('has one time');
	await expect(save('20:30')).resolves.toBeNull();
});

it('staff told of a moved appointment changes nothing about what the guest has still to hear', async () => {
	const world = await staffResort({});
	await world.link('mali', 'Umali');
	await world.choose({ smoved: ['mali'] });
	const id = await world.desk(2, '10:00');
	await world.later();
	world.pushes.length = 0;
	const before = world.sent().length;
	await world.move(id, 2, '12:00');
	await world.later();
	expect(world.pushes.map((push) => push.to)).toEqual(['Umali']);
	const jobs = await world.t.run((ctx) => ctx.db.query('notificationJobs').collect());
	expect(jobs.filter((job) => job.audience === 'staff').flatMap((job) => [job.covers, job.told])).toEqual(jobs.filter((job) => job.audience === 'staff').flatMap(() => [undefined, undefined]));
	// The guest still hears of the new time, by their own message.
	expect(world.sent().slice(before).map((line) => line.replace(/^\S+ \S+ /, ''))).toEqual([expect.stringMatching(/moved|changed|new time/i)]);
});

describe('what is and is not a code', () => {
	const kept = (world: World) => world.t.run(async (ctx) => ({
		chats: (await ctx.db.query('conversations').collect()).length,
		words: (await ctx.db.query('channelEvents').collect()).flatMap((event) => event.messageText ?? []),
	}));

	it('a nearly right one is refused and not kept; a word that starts the same way is chat', async () => {
		const world = await staffResort({});
		await world.says('Ua', 'LINK-ABCDEFGHJ');
		await world.says('Ua', 'LINK-ABCDEFGHJKMN');
		expect(world.replies.map((reply) => reply.text.includes('doesn’t work'))).toEqual([true, true]);
		expect(await kept(world)).toEqual({ chats: 0, words: [] });
		const text = await world.code('staff', world.refs.mali.split(':')[1]);
		await world.says('Ub', text.toLowerCase());
		await world.says('Uc', 'Is the link-experience included?');
		expect(await world.links()).toEqual([]);
		expect((await kept(world)).words.sort()).toEqual(['Is the link-experience included?', text.toLowerCase()].sort());
	});

	it('typed in a group it ends there, unanswered and not kept', async () => {
		const world = await staffResort({});
		const text = await world.code('staff', world.refs.mali.split(':')[1]);
		await world.t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{ eventKey: 'group', eventType: 'message', sourceType: 'group', replyToken: 'r', messageText: text }] });
		await world.settle();
		expect([world.replies, await kept(world)]).toEqual([[], { chats: 0, words: [] }]);
		await world.says('Umali', text);
		expect(await world.links()).toEqual([]);
	});
});

it('deleting a booking takes the staff messages about it, and their words', async () => {
	const world = await staffResort({});
	await world.link('owner', 'Uowner');
	await world.choose({ newb: ['owner'] });
	world.line.does = 'down';
	const stay = await newStay(world);
	const rows = () => world.t.run(async (ctx) => ({
		about: (await ctx.db.query('notificationJobs').collect()).filter((job) => job.audience === 'staff').map((job) => job.subjectId),
		sends: (await ctx.db.query('staffSends').collect()).length,
	}));
	expect(await rows()).toEqual({ about: [stay], sends: 1 });
	// Only an unpaid cancelled or pending booking can be deleted.
	await world.t.run((ctx) => ctx.db.patch(stay, { status: 'cancelled' }));
	await world.admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId: stay });
	expect(await rows()).toEqual({ about: [], sends: 0 });
});

describe('a transfer to check and an approval to give', () => {
	const TOKEN = 'guest-link-token';
	/** A web stay whose guest says the transfer is sent. */
	const sentTransfer = async (world: World) => {
		const { t, admin } = world;
		const { revision } = await admin.query(api.settings.guestPayments.get, {});
		await admin.mutation(api.settings.guestPayments.update, { expectedRevision: revision, stayGuestTransfer: true, transferAccount: { bankName: 'Sample Bank', accountName: 'Resort Co., Ltd.', accountNumber: '123-4-56789-0', promptPayId: '0105555123450' } });
		const bookingId = await world.book({ guestName: 'Emma Sample', source: 'web', accessToken: TOKEN, unpaidHoldExpiresAt: Date.now() + 2 * 3_600_000 });
		const { checkId } = await t.mutation(api.bookings.transferChecks.startTransfer, { bookingId, accessToken: TOKEN });
		const guest = { bookingId, accessToken: TOKEN, checkId };
		await t.mutation(api.bookings.transferChecks.markTransferSent, guest);
		// The same transfer reported twice is one message.
		await t.mutation(api.bookings.transferChecks.markTransferSent, guest);
		await world.settle();
		return checkId;
	};

	it('a sent transfer goes at once, again after a day with how long, and never once it is answered', async () => {
		const world = await staffResort({});
		await world.link('owner', 'Uowner');
		await world.choose({ transfer: ['owner', 'mali'] });
		const checkId = await sentTransfer(world);
		await world.later();
		expect(world.pushes.map((push) => push.to)).toEqual(['Uowner']);
		expect(world.pushes[0].text).toMatch(/^Emma says a bank transfer is sent for .+\. Please check the bank\./);
		expect(world.pushes[0].text).toContain(`/admin/transfers?check=${checkId}`);
		await world.until(Date.now() + 25 * 3_600_000, []);
		expect(world.pushes).toHaveLength(2);
		expect(world.pushes[1].text).toMatch(/^Still waiting after 2[4-6] hours/);
		await world.t.run((ctx) => ctx.db.patch(checkId, { state: 'closed', closeReason: 'not_found' }));
		await world.until(Date.now() + 50 * 3_600_000, []);
		expect(world.pushes).toHaveLength(2);
	});

	it('an approval goes to who may give it, never to who asked, and not once it ran out', async () => {
		const world = await staffResort({}), { t } = world;
		await world.link('owner', 'Uowner');
		await world.choose({ approval: ['owner'] });
		const request = async (patch: Record<string, unknown> = {}) => {
			const id = await t.run(async (ctx) => {
				const orderId = await ctx.db.insert('orders', { orderNumber: 7, status: 'draft', itemCount: 0, hasItems: false, currency: 'THB', total: 30000, due: 30000, revision: 1, createdBy: 'till', createdAt: Date.now(), updatedAt: Date.now() });
				const lineId = await ctx.db.insert('orderLines', { orderId, kind: 'service', name: 'Massage', qty: 1, unitPrice: 30000, catalogUnitPrice: 30000, currency: 'THB', createdAt: Date.now() });
				return await ctx.db.insert('staffApprovalRequests', {
					kind: 'discount', orderId, orderRevision: 1, orderFingerprint: '', amount: 3000, percent: 1000, totalBefore: 30000, totalAfter: 27000, reason: 'My private words', status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + 300_000,
					requesterEmail: 'till@example.com', requesterTokenIdentifier: 'till', requesterAccessFingerprint: '', rulesRevision: 0,
					payload: { kind: 'discount', lineId, discount: { type: 'percent', value: 1000 } }, ...patch,
				});
			});
			await t.mutation(internal.notifications.staff.approvalAsked, { requestId: id });
			await world.later(1);
			return id;
		};
		const id = await request();
		expect(world.pushes.map((push) => push.to)).toEqual(['Uowner']);
		expect(world.pushes[0].text).toContain(`/admin/today?approval=${id}`);
		expect(world.pushes[0].text).not.toContain('private words');
		await request({ requesterEmail: 'desk@example.com' });
		await request({ expiresAt: Date.now() - 1 });
		expect(world.pushes).toHaveLength(1);
	});

	it('off, nothing goes', async () => {
		const world = await staffResort({});
		await world.link('owner', 'Uowner');
		await sentTransfer(world);
		await world.until(Date.now() + 25 * 3_600_000, []);
		expect([world.pushes, await world.staffJobs()]).toEqual([[], []]);
	});
});
