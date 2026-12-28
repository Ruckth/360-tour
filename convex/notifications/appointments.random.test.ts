// @vitest-environment edge-runtime
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { spa } from '../testing/appointments.test-support';
import { closeResort, openResort, start, type Mail } from '../testing/notifications.test-support';
import { DAY_MS } from '../shared/time';

/**
 * Whatever staff do and however the email provider answers, each guest ends up knowing how their appointments are.
 * Every run is a random row of steps, judged only by what reached the guests and what staff see on their lists:
 * (a) at the end each guest last heard how it is, or staff have it on a list, or it is too late, or its deposit is open;
 * (b) no message says what they knew already, or anything but what is due; (c) nothing is called off that they never
 * heard of; (d) no message shows another guest's name, visit, time or price; (e) no list asks staff to say what is not so.
 *
 * Other runs: `NEWS_SEEDS=1000-1999 bun run vitest run convex/notifications/appointments.random.test.ts`, with
 * `NEWS_LOG=1` and `--disable-console-intercept` to see every step.
 */
beforeEach(openResort);
afterEach(closeResort);

const [FROM, TO] = (process.env.NEWS_SEEDS ?? '1-200').split('-').map(Number);
const RUNS_A_WORLD = 20;
const MINUTE = 60_000, TICK = 10 * MINUTE;
const commands = api.services.commands;

/** The same numbers for the same seed (mulberry32). */
function dice(seed: number) {
	let state = seed;
	const next = () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
	};
	const under = (n: number) => Math.floor(next() * n);
	return { under, chance: (share: number) => next() < share, pick: <T>(list: readonly T[]) => list[under(list.length)] };
}

type Marks = { customer?: string; phone: string; email: string };
/** The guest who was told is still the one who has it: the same phone and email, or one of the three is the same and they are not two customers. `kept`: what is left of a customer after the merges. */
function isSame(a: Marks, b: Marks, kept: (customer: string) => string) {
	if (a.phone === b.phone && a.email === b.email) return true;
	if (a.customer && b.customer) return kept(a.customer) === kept(b.customer);
	return a.phone === b.phone || a.email === b.email;
}
/** What a guest knows of an appointment from one moment on: on at this start, or off. */
type Fact = { on: boolean; at: number; marks: Marks };
type Kind = 'booked' | 'moved' | 'dropped' | 'remind';
type Visit = { id: Id<'appointments'>; revision: number; service: string; price: string; name: string; marks: Marks; status: string; start: number; offSince: number; unpaid: boolean; facts: Fact[] };

const SERVICES = [['Herbal massage', 111_100], ['Stone massage', 444_400], ['Foot massage', 222_200], ['Aroma massage', 333_300]] as const;
const DEPOSIT = 'Stone massage';
const money = (satang: number) => `฿${(satang / 100).toLocaleString('en-US')}`;
const kindOf = (subject: string): Kind => subject.startsWith('Reminder') ? 'remind' : subject.includes('cancelled') ? 'dropped' : subject.includes('changed') ? 'moved' : 'booked';
const listed = (text: string) => [...text.matchAll(/Service: (.+)\n(?:.+\n)*?Day: (.+)\nTime: (\d\d:\d\d)/g)].map(([, service, day, time]) => ({ service, at: Date.parse(`${day} ${time} GMT+0700`) }));
/** The table: what there is to say, given what they last heard. */
const news = (heard: Fact | undefined, now: { on: boolean; start: number }) =>
	!now.on ? heard?.on ? { kind: 'dropped', at: heard.at } as const : null : !heard?.on ? { kind: 'booked', at: now.start } as const : heard.at === now.start ? null : { kind: 'moved', at: now.start } as const;

type World = Awaited<ReturnType<typeof newWorld>>;
async function newWorld() {
	const made = await spa({});
	const services = [];
	for (const [name, price] of SERVICES) {
		const ranged = name === DEPOSIT ? { rangedPrice: { minimum: price, maximum: price + 10_000, deposit: 30_000, conditions: 'Oil.' } } : {};
		services.push(await made.service(name.toLowerCase().replace(' ', '-'), name, { price, ...ranged }));
	}
	return { ...made, services };
}

/** One run. Returns what went wrong, with every step, and counts which exceptions applied. */
async function run(world: World, seed: number, begin: number, met: Map<string, number>) {
	const log: string[] = [], wrong: string[] = [];
	// The test server only writes it down when a scheduled step throws.
	const thrown = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		await steps(world, seed, begin, met, log, wrong);
	} catch (error) {
		wrong.push(String(error));
	}
	for (const [text, error] of thrown.mock.calls) if (String(text).includes('scheduled function')) wrong.push(`a step threw: ${String(error)}`);
	thrown.mockRestore();
	if (process.env.NEWS_LOG) {
		if (wrong.length) log.push(...(await world.jobs()).map(({ _id, message, state, reason, subjectId, covers, told, tries, carrier }) => JSON.stringify({ _id, message, state, reason, subjectId, covers, told, tries, carrier })));
		process.stderr.write(`seed ${seed}\n  ${log.join('\n  ')}\n`);
	}
	return wrong.length ? `seed ${seed}: ${wrong[0]}\n  ${log.join('\n  ')}` : null;
}

async function steps(world: World, seed: number, begin: number, met: Map<string, number>, log: string[], wrong: string[]) {
	const { t, admin, provider, services, staffId, otherStaffId } = world;
	const { under, chance, pick } = dice(seed);
	const visits: Visit[] = [];
	const clock = (at: number) => new Date(at + 7 * 3_600_000).toISOString().slice(8, 16).replace('T', ' ');
	const note = (text: string) => log.push(`${clock(Date.now())} ${text}`);
	const fail = (text: string) => { wrong.push(text); note(`!! ${text}`); };
	const reminders = chance(0.25), seen = { takes: provider.takes.length, jobs: new Set<string>() };
	const people = {
		guest: { guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: 'guest@example.com' },
		other: { guestName: 'Other Person', guestPhone: '+66810000002', guestEmail: 'other@example.com' },
	};
	// Their own for each run: a merge is for good.
	const customers = await t.run((ctx) => Promise.all(['One', 'Two', 'Three'].map((name) => ctx.db.insert('customers', { name: `Saved Guest ${name}`, revision: 0, createdBy: 'desk@example.com', createdAt: 1, updatedAt: 1 }))));
	const merged = new Map<string, Id<'customers'>>();
	const open = () => customers.filter((id) => !merged.has(id));
	const kept = (customer: string): string => { const into = merged.get(customer); return into ? kept(into) : customer; };
	const settings = (change: (row: Awaited<ReturnType<typeof world.settings>>) => object) => t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, change(row)); });
	const switchBooked = (on: boolean) => settings(({ config }) => ({ config: { ...config, messages: { ...config.messages, booked: { ...config.messages.booked, on } } } }));

	const heard = (visit: Visit) => [...visit.facts].reverse().find((fact) => isSame(fact.marks, visit.marks, kept));
	/** Reads each visit as it is now, then every mail that came since: nothing about a visit changes in between. */
	async function look() {
		const { rows, off } = await t.run(async (ctx) => ({
			rows: await Promise.all(visits.map((visit) => ctx.db.get(visit.id))),
			off: (await ctx.db.query('notificationJobs').collect()).filter((job) => job.message === 'booked' && job.state === 'skipped' && job.reason === 'off').map((job) => ({ job: job._id, id: job.subjectId })),
		}));
		for (const [index, visit] of visits.entries()) {
			const row = rows[index]!;
			Object.assign(visit, {
				revision: row.revision ?? 0, name: row.guestName, status: row.status, start: row.start, offSince: row.cancelledAt ?? 0, unpaid: row.rangeOffer !== undefined && row.amountPaid === 0,
				marks: { customer: row.attendeeId, phone: row.guestPhone.replace(/\D/g, ''), email: row.guestEmail ?? '' },
			});
		}
		for (const { mail, again } of provider.takes.slice(seen.takes)) {
			// Asked once more, as no answer came: one email, but what it says is said to whoever has the visit by then.
			if (again) for (const line of listed(mail.text)) for (const visit of visits) { if (visit.service === line.service) visit.facts.push({ on: kindOf(mail.subject) !== 'dropped', at: line.at, marks: visit.marks }); }
			else read(mail);
		}
		seen.takes = provider.takes.length;
		// The owner sends no confirmation: they know of it from booking it.
		for (const { job, id } of off) {
			const visit = visits.find((item) => item.id === id);
			if (seen.jobs.has(job) || !visit) continue;
			seen.jobs.add(job);
			if (!heard(visit)) visit.facts.push({ on: true, at: visit.start, marks: visit.marks });
		}
	}
	function read(mail: Mail) {
		const kind = kindOf(mail.subject), copy = mail.key.includes('resend-'), lines = listed(mail.text), to = String(mail.to);
		note(`   mail ${copy ? 'again ' : ''}${kind} to ${to}: ${lines.map((line) => `${line.service} ${clock(line.at)}`).join(', ')} (${clock(mail.at)})`);
		if (!lines.length) fail('a mail that lists nothing');
		for (const visit of visits) {
			const line = lines.find((item) => item.service === visit.service);
			if (!line) { if (mail.text.includes(visit.price) || mail.text.includes(visit.service)) fail(`(d) something of ${visit.service} shows`); continue; }
			if (visit.marks.email !== to || !mail.text.includes(visit.name) || mail.text.includes(visit.name === people.guest.guestName ? people.other.guestName : people.guest.guestName)) fail(`(d) ${visit.service} of ${visit.name} went to ${to}`);
			const last = heard(visit), on = visit.status !== 'cancelled', due = news(last, { on, start: visit.start });
			visit.facts.push({ on: kind !== 'dropped', at: line.at, marks: visit.marks });
			if (visit.unpaid && kind !== 'dropped') fail(`(b) ${visit.service}: "${kind}" while its deposit is open`);
			else if (kind === 'dropped' && !last?.on && !copy) fail(`(c) ${visit.service} is called off and was never on`);
			else if (kind === 'remind' ? !on || line.at !== visit.start : !copy && (due?.kind !== kind || due.at !== line.at)) fail(`(b) ${visit.service}: "${kind}" where ${due ? `"${due.kind}" ${clock(due.at)}` : 'nothing'} was due`);
		}
	}
	/** Time passes, with all the server scheduled for it, and for some runs its clock of every ten minutes, which makes reminders. */
	const pass = async (minutes: number) => {
		note(`+${minutes} min`);
		const end = Date.now() + minutes * MINUTE;
		let over = false;
		setTimeout(() => { over = true; }, minutes * MINUTE);
		let ticks = 0;
		for (let at = Math.ceil((Date.now() + 1) / TICK) * TICK; reminders && at <= end; at += TICK) setTimeout(() => { ticks++; }, at - Date.now());
		for (let turn = 0; !over; turn++) {
			if (turn > 1_000) throw new Error('The server keeps scheduling work.');
			vi.advanceTimersToNextTimer();
			await t.finishInProgressScheduledFunctions();
			for (; ticks; ticks--) await t.mutation(internal.notifications.run.tick, {});
		}
		await look();
	};
	/** Staff may be refused, as on the screen: then nothing happened. */
	const command = async (text: string, work: () => Promise<unknown>) => {
		note(text);
		try { await work(); } catch (error) { if (!(error instanceof ConvexError)) throw error; log.push('   refused'); }
		return true;
	};
	const fresh = (visit: Visit) => ({ appointmentId: visit.id, expectedRevision: visit.revision });
	const slot = (soon: boolean) => soon ? Math.ceil(Date.now() / (30 * MINUTE)) * 30 * MINUTE + pick([1, 2, 4, 6]) * 30 * MINUTE : begin - 12 * 60 * MINUTE + DAY_MS + pick([10, 12, 14, 16]) * 60 * MINUTE;
	const pay = (visit: Visit) => command(`pay ${visit.service}`, async () => {
		const { rangeOffer } = await world.appointment(visit.id);
		await admin.mutation(commands.recordAppointmentDeposit.recordAppointmentDeposit, { ...fresh(visit), offerVersion: rangeOffer!.version, method: 'cash', idempotencyKey: `pay-${seed}-${log.length}` });
	});
	const book = async () => {
		const index = visits.length, [service, price] = SERVICES[index], at = slot(chance(0.2));
		await command(`book ${service} ${clock(at)}`, async () => {
			const same = visits.find((visit) => visit.status === 'booked' && visit.start === at);
			const { appointmentId } = await admin.mutation(commands.createAppointment.createAppointment, { serviceId: services[index], staffId: same ? otherStaffId : pick([staffId, otherStaffId]), start: at, ...people.guest });
			visits.push({ id: appointmentId, revision: 0, service, price: money(price), name: '', marks: { phone: '', email: '' }, status: '', start: 0, offSince: 0, unpaid: false, facts: [] });
		});
		if (service === DEPOSIT && visits.length > index && chance(0.8)) await pay(visits[index]);
		return true;
	};
	let paused = false;
	const pause = async (on: boolean) => {
		paused = on;
		note(on ? 'pause' : 'resume');
		await settings(() => ({ paused: on ? { at: Date.now(), by: 'desk@example.com' } : undefined }));
	};
	const sendHeld = async () => {
		const { held } = await admin.query(api.notifications.admin.problems, { seenOn: '2026-11-03' });
		if (held.length) await command(`send ${held.length} held`, () => admin.mutation(api.notifications.admin.decideHeld, { ids: held.map((item) => item.id), send: true }));
	};
	const details = (visit: Visit, text: string, change: object) => command(`${text} of ${visit.service}`, async () => {
		const row = await world.appointment(visit.id);
		await admin.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, { ...fresh(visit), guestName: row.guestName, guestPhone: row.guestPhone, guestEmail: row.guestEmail, notes: '', ...change });
	});
	const link = (visit: Visit, customerId: Id<'customers'> | null) => command(`link ${visit.service} to ${customerId ? `profile ${customers.indexOf(customerId) + 1}` : 'nobody'}`, () => admin.mutation(commands.setAppointmentAttendee.setAppointmentAttendee, { ...fresh(visit), customerId, reason: 'Known guest' }));
	const off = (visit: Visit) => visit.status === 'cancelled';
	/** How often each is tried, and what it does; false when there is nothing for it to do. */
	const choices: [number, (visit: Visit) => Promise<boolean> | boolean][] = [
		[4, () => visits.length < SERVICES.length && book()],
		[7, (visit) => !off(visit) && command(`cancel ${visit.service}`, () => admin.mutation(commands.cancelAppointment.cancelAppointment, { ...fresh(visit), reason: 'Private staff remark' }))],
		[12, (visit) => off(visit) && command(`restore ${visit.service}`, () => admin.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, { ...fresh(visit), status: 'booked', reason: 'Wrong one', effectiveAt: Date.now() }))],
		// Of a cancelled one it only corrects the time.
		[6, async (visit) => { const at = slot(chance(0.15)); return await command(`${off(visit) ? 'correct the time of' : 'move'} ${visit.service} to ${clock(at)}`, () => admin.mutation(commands.rescheduleAppointment.rescheduleAppointment, { ...fresh(visit), start: at, staffId: pick([staffId, otherStaffId]) })); }],
		[2, (visit) => details(visit, 'correct the phone', { guestPhone: pick(['+66810000011', '+66810000012']) })],
		[2, (visit) => details(visit, 'correct the email', { guestEmail: pick(['guest2@example.com', 'guest3@example.com']) })],
		[2, (visit) => link(visit, pick([...open(), null]))],
		// To another profile, while the phone and email stay.
		[3, (visit) => { const others = open().filter((id) => id !== visit.marks.customer); return visit.marks.customer !== undefined && others.length > 0 && link(visit, pick(others)); }],
		// Its profile turns out to be another's double. Staff may put it on the one that is left, at once or later.
		[4, async (visit) => {
			const source = open().find((id) => id === visit.marks.customer), others = open().filter((id) => id !== source);
			if (!source || !others.length) return false;
			const destination = pick(others), at = customers.indexOf(source) + 1;
			await command(`merge profile ${at} into ${customers.indexOf(destination) + 1}`, async () => {
				const [from, into] = await t.run((ctx) => Promise.all([source, destination].map((id) => ctx.db.get(id))));
				await admin.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: destination, sourceRevision: from!.revision ?? 0, destinationRevision: into!.revision ?? 0, reason: 'Same guest', idempotencyKey: `merge-${source}` });
				merged.set(source, destination);
			});
			return chance(0.3) || await link(visit, destination);
		}],
		[2, (visit) => details(visit, 'hand over', visit.name === people.guest.guestName ? people.other : people.guest)],
		[2, async (visit) => {
			const payment = await t.run((ctx) => ctx.db.query('appointmentPayments').filter((q) => q.and(q.eq(q.field('appointmentId'), visit.id), q.eq(q.field('status'), 'recorded'))).first());
			return payment !== null && command(`take back the payment of ${visit.service}`, () => admin.mutation(commands.correctAppointmentPaymentEntry.correctAppointmentPaymentEntry, { ...fresh(visit), paymentId: payment._id, idempotencyKey: `unpay-${seed}-${log.length}`, action: 'cancel', reason: 'Wrong one' }));
		}],
		[1, (visit) => visit.unpaid && pay(visit)],
		[4, async () => {
			const open = (await admin.query(api.bookings.guestEmailDelivery.failed, { seenOn: '2026-11-03' })).filter((row) => row.canResend);
			return open.length > 0 && command('send again', () => admin.mutation(api.bookings.guestEmailDelivery.resend, { id: pick(open).id, providerChecked: true }));
		}],
		[2, async () => { if (paused) return false; await pause(true); return true; }],
		[12, async () => { if (!paused) return false; await pause(false); await sendHeld(); return true; }],
		[1, async () => { const on = chance(0.5); note(`"booked" ${on ? 'on' : 'off'}`); await switchBooked(on); return true; }],
		[6, () => { provider.does = pick(['accept', 'accept', 'busy', 'busy', 'refuse', 'lose']); note(`provider: ${provider.does}`); return true; }],
	];
	const draw = choices.flatMap(([weight, step]) => Array<typeof step>(weight).fill(step));

	// Some were booked before the owner started sending: those guests know the time they booked.
	const early = chance(0.15);
	if (early) await settings(() => ({ on: false }));
	await book();
	if (early) {
		await look();
		for (const visit of visits) visit.facts.push({ on: true, at: visit.start, marks: visit.marks });
		note('start sending');
		await settings(() => ({ on: true, since: Date.now() }));
	}
	await look();
	for (let left = 5 + under(8); left > 0 && !wrong.length; left--) {
		if (chance(0.5)) await pass(chance(0.6) ? 1 + under(7) : 8 + under(33));
		while (!await pick(draw)(pick(visits)));
		await look();
	}

	provider.does = 'accept';
	note('the provider answers again');
	if (paused) await pause(false);
	const over = Date.now() + 20 * MINUTE;
	await sendHeld();
	await pass(60);
	if (!wrong.length) {
		const { failed } = await admin.query(api.notifications.admin.problems, { seenOn: '2026-11-03' });
		const emails = await t.run(async (ctx) => Promise.all((await ctx.db.query('guestEmailDeliveries').collect()).filter((row) => row.state === 'failed' && row.jobId).map(async (row) => (await ctx.db.get(row.jobId!))!)));
		const toCall = failed.flatMap((row) => 'appointments' in row ? row.appointments!.map((item) => ({ id: item.appointmentId, kind: row.message, at: item.start })) : []);
		const toResend = emails.flatMap((job) => (job.covers ?? []).map((item) => ({ id: item.id, kind: job.message, at: item.at })));
		for (const { id, kind, at } of toCall) {
			const visit = visits.find((item) => item.id === id)!;
			if (kind === 'dropped' ? !off(visit) : off(visit) || visit.start !== at) fail(`(e) staff are asked to say "${kind}" ${clock(at)} of ${visit.service}`);
		}
		for (const visit of visits) {
			const due = news(heard(visit), { on: visit.status !== 'cancelled', start: visit.start });
			if (!due) continue;
			const why = [...toCall, ...toResend].some((item) => item.id === visit.id && item.kind === due.kind && item.at === due.at) ? 'on the staff list'
				: due.at <= Math.max(over, visit.offSince) ? 'too late'
				: visit.unpaid && visit.status !== 'cancelled' ? 'waits for its deposit' : null;
			if (why) { met.set(why, (met.get(why) ?? 0) + 1); note(`${visit.service}: "${due.kind}" is missing, ${why}`); }
			else fail(`(a) ${visit.service}: the guest never heard "${due.kind}" ${clock(due.at)}`);
		}
	}
}

it(`runs ${FROM} to ${TO}: every guest knows how their appointments are, and hears nothing twice`, { timeout: Math.max(60_000, (TO - FROM) * 2_000) }, async () => {
	const broken: string[] = [], met = new Map<string, number>();
	let world: World | null = null;
	for (let seed = FROM; seed <= TO; seed++) {
		if ((seed - FROM) % RUNS_A_WORLD === 0) { closeResort(); openResort(); world = await newWorld(); }
		const { t, provider } = world!, begin = start + ((seed - FROM) % RUNS_A_WORLD) * 2 * DAY_MS;
		vi.setSystemTime(begin);
		provider.does = 'accept';
		const found = await run(world!, seed, begin, met);
		if (found) broken.push(found);
		await t.run(async (ctx) => {
			for (const table of ['notificationJobs', 'guestEmailDeliveries', 'appointments', 'appointmentPayments', 'recordChanges'] as const) for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
			const row = (await ctx.db.query('notificationSettings').first())!;
			await ctx.db.patch(row._id, { config: { ...row.config, messages: { ...row.config.messages, booked: { ...row.config.messages.booked!, on: true } } } });
		});
	}
	if (process.env.NEWS_SEEDS) process.stderr.write(`${TO - FROM + 1} runs, ${broken.length} broken; missing with a reason: ${JSON.stringify(Object.fromEntries(met))}\n`);
	expect(broken.length ? `${broken.length} broken: ${broken.map((text) => text.slice(0, text.indexOf('\n'))).slice(0, 40).join('\n')}\n\n${broken.slice(0, 3).join('\n\n')}` : '').toBe('');
});
