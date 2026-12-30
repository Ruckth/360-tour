// @vitest-environment edge-runtime
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { spa } from '../testing/appointments.test-support';
import { closeResort, config, openResort, start, type Mail } from '../testing/notifications.test-support';
import { both, onWhatsapp } from '../testing/whatsapp.test-support';
import { DAY_MS } from '../shared/time';
import { counts } from './model';

/**
 * Whatever staff do and however the providers answer, each guest ends up knowing how their appointments are: by email
 * alone, and on WhatsApp or LINE first with email as the next app.
 * Every run is a random row of steps, judged only by what reached the guests and what staff see on their lists:
 * (a) at the end each guest last heard how it is, or staff have it on a list, or it is too late, or its deposit is open;
 * (b) no message says what they knew already, or anything but what is due; (c) nothing is called off that they never
 * heard of; (d) no message shows another guest's name, visit, time or price; (e) no list asks staff to say what is not so;
 * (f) nothing goes on WhatsApp without a yes for that number, or after a stop; (g) a message goes on WhatsApp once, and by
 * email after it only when it failed or nothing showed within the wait that it arrived; (h) then email does follow, or
 * staff have it on a list. A WhatsApp message counts as heard until Meta says that it did not arrive.
 * On LINE (guests who booked in our chat) there are no receipts: what LINE accepts counts as arrived, unless the guest
 * turns out to have blocked us within the wait; after a lost answer it may have arrived or not. A message's wait counts
 * from when it was first tried.
 * Known and left: (h) does not hold when, at the very moment the wait is over, the appointment is otherwise (cancelled by
 * mistake, say, and restored minutes later) or no longer has the same contact as the others in its message. Then it is
 * told again only when Meta says that the message failed.
 *
 * Other runs: `NEWS_SEEDS=1000-1999 bun run vitest run convex/notifications/appointments.random.test.ts`, with
 * `NEWS_LOG=1` and `--disable-console-intercept` to see every step, and `-t WhatsApp` for only those.
 */
beforeEach(openResort);
afterEach(closeResort);

const seeds = (usual: string) => (process.env.NEWS_SEEDS ?? usual).split('-').map(Number);
const RUNS_A_WORLD = 20;
const MINUTE = 60_000, TICK = 10 * MINUTE;
/** What the owner starts with: this long an app gets to show that a message arrived. */
const WAIT = 30 * MINUTE;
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
	return a.phone === b.phone || a.email !== '' && a.email === b.email;
}
/** What a guest knows of an appointment from one moment on: on at this start, or off, and with whom when told. `text`: from this WhatsApp message. */
type Fact = { on: boolean; at: number; with?: string; marks: Marks; text?: Text };
/** A message on WhatsApp or LINE, the job it is for, and what is known of it since. */
type Text = { index: number; job: string; at: number; to?: string; came?: { as: 'delivered' | 'read' | 'failed'; at: number } };
/** How a visit was from one moment on. */
type Was = { from: number; on: boolean; start: number; unpaid: boolean; marks: Marks };
type Kind = 'booked' | 'moved' | 'dropped' | 'remind';
type Visit = { id: Id<'appointments'>; revision: number; service: string; price: string; name: string; marks: Marks; status: string; start: number; offSince: number; unpaid: boolean; yes: number | null; with: string; facts: Fact[]; was: Was[]; maybe: Fact[]; chat?: { to: string; since: number } };

const SERVICES = [['Herbal massage', 111_100], ['Stone massage', 444_400], ['Foot massage', 222_200], ['Aroma massage', 333_300]] as const;
const DEPOSIT = 'Stone massage';
const money = (satang: number) => `฿${(satang / 100).toLocaleString('en-US')}`;
const kindOf = (subject: string): Kind => /^(Reminder|Today )/.test(subject) ? 'remind' : subject.includes('cancelled') ? 'dropped' : subject.includes('changed') ? 'moved' : 'booked';
const KINDS = { appointment_booked_v1: 'booked', appointment_moved_v1: 'moved', appointment_dropped_v1: 'dropped', appointment_remind_v1: 'remind' } as Record<string, Kind | undefined>;
const listed = (text: string) => [...text.matchAll(/Service: (.+)\n(?:.+\n)*?Day: (.+)\nTime: (\d\d:\d\d)/g)].map(([, service, day, time]) => ({ service, at: Date.parse(`${day} ${time} GMT+0700`) }));
/** The table: what there is to say, given what they last heard. */
const news = (heard: Fact | undefined, now: { on: boolean; start: number; with: string }) =>
	!now.on ? heard?.on ? { kind: 'dropped', at: heard.at } as const : null : !heard?.on ? { kind: 'booked', at: now.start } as const
		: heard.at === now.start && !(heard.with && now.with && heard.with !== now.with) ? null : { kind: 'moved', at: now.start } as const;

const inOneLine = ({ day, list }: Record<string, string>) => list.split('; ').map((line) => ({ service: line.slice(6).split(', ')[0], at: Date.parse(`${day} ${line.slice(0, 5)} GMT+0700`) }));

/** `listed` for LINE's short text: each appointment is its service and, below, its day and time. */
const listedOnLine = (text: string) => text.split('\n').flatMap((line, index, all) => {
	const when = /^(.+) · (\d\d:\d\d)$/.exec(all[index + 1] ?? '');
	return when && SERVICES.some(([name]) => name === line) ? [{ service: line, at: Date.parse(`${when[1]} ${when[2]} GMT+0700`) }] : [];
});
const LINE_CHAT = 'Uguest';

/** LINE allowed and first, email next. */
function lineFirst() {
	const usual = config();
	return config({}, { allowed: { whatsapp: false, email: true, line: true }, usual: { ...usual.usual, guest: { order: ['line', 'email', 'whatsapp'], use: { line: 'turn', email: 'turn', whatsapp: 'turn' } } } });
}

/** A push that reached the guest: `at` when it was first tried, which is what its wait counts from; `acked` when LINE's answer reached us. */
type Push = { at: number; to: string; text: string; key: string; job: string; acked?: number };

/** A fake LINE in front of the fake mail provider. */
function fakeLine(jobOf: (key: string) => Promise<string>) {
	const line = { does: 'accept' as 'accept' | 'refuse' | 'lose' | 'used_up', blocked: false, arrives: () => true as boolean, pushes: [] as Push[], unreached: [] as string[], taken: new Set<string>(), tried: new Map<string, number>() };
	const before = globalThis.fetch;
	vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input), answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
		if (url.startsWith('https://api.resend.com/')) return await before(input, init);
		// The chat's own answer to their “stop” may look for a model: there is none here.
		if (!url.startsWith('https://api.line.me/')) throw new TypeError('fetch failed');
		if (!url.endsWith('/push')) return answer(200, url.endsWith('/quota') ? { type: 'limited', value: 300 } : { totalUsage: 0 });
		const key = new Headers(init?.headers).get('x-line-retry-key')!, { to, messages } = JSON.parse(String(init?.body)) as { to: string; messages: { text: string }[] };
		const earlier = line.pushes.find((push) => push.key === key);
		if (!line.tried.has(key)) line.tried.set(key, Date.now());
		// LINE knows a key it took and says so, whatever else is wrong by then.
		if (line.does === 'refuse' && !line.taken.has(key)) return answer(400, { message: 'Not this one' });
		if (line.does === 'used_up' && !line.taken.has(key)) return answer(429, { message: 'You have reached your monthly limit.' });
		// With its answer lost, a push reached LINE or never did.
		const lost = line.does === 'lose', taken = line.taken.has(key), reached = !lost || line.arrives();
		// Somebody who blocked us gets nothing and LINE takes it all the same. We can't tell, so until LINE says they
		// blocked us it counts here as it does there.
		if (!earlier && !taken && reached) line.pushes.push({ at: line.tried.get(key)!, to, text: messages[0].text, key, job: await jobOf(key) });
		if (reached) line.taken.add(key);
		else line.unreached.push(messages[0].text);
		if (lost) throw new TypeError('fetch failed');
		const push = line.pushes.find((item) => item.key === key);
		if (push) push.acked ??= Date.now();
		return answer(taken ? 409 : 200);
	});
	return line;
}

type Mode = 'email' | 'whatsapp' | 'line';
type World = Awaited<ReturnType<typeof newWorld>>;
async function newWorld(mode: Mode) {
	if (mode === 'line') { vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'line_test_only'); vi.stubEnv('LINE_CHANNEL_SECRET', 'secret_test_only'); }
	const made = await spa(mode === 'whatsapp' ? { config: both() } : mode === 'line' ? { config: lineFirst() } : {}), whatsapp = mode === 'whatsapp' ? await onWhatsapp(made) : null;
	const line = mode === 'line' ? fakeLine((key) => made.t.run(async (ctx) => String((await ctx.db.query('staffSends').collect()).find((send) => send.retryKey === key)!.jobId))) : null;
	const chat = line ? await made.t.run((ctx) => ctx.db.insert('conversations', { channel: 'line', visitorId: `line:${LINE_CHAT}`, channelRecipientId: LINE_CHAT, lastSeenAt: Date.now(), createdAt: Date.now(), messageCount: 0 })) : null;
	const services = [];
	for (const [name, price] of SERVICES) {
		const ranged = name === DEPOSIT ? { rangedPrice: { minimum: price, maximum: price + 10_000, deposit: 30_000, conditions: 'Oil.' } } : {};
		services.push(await made.service(name.toLowerCase().replace(' ', '-'), name, { price, ...ranged }));
	}
	return { ...made, whatsapp, line, chat, services };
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
		if (wrong.length) log.push(...(await world.jobs()).map(({ _id, message, state, reason, contactAt, subjectId, covers, told, tries, carrier }) => JSON.stringify({ _id, message, state, reason, contactAt, subjectId, covers, told, tries, carrier })));
		process.stderr.write(`seed ${seed}\n  ${log.join('\n  ')}\n`);
	}
	return wrong.length ? `seed ${seed}: ${wrong[0]}\n  ${log.join('\n  ')}` : null;
}

async function steps(world: World, seed: number, begin: number, met: Map<string, number>, log: string[], wrong: string[]) {
	const { t, admin, provider, whatsapp, line, chat, services, staffId, otherStaffId } = world;
	const { under, chance, pick } = dice(seed);
	const visits: Visit[] = [], texts: Text[] = [], stops = new Map<string, number>();
	const clock = (at: number) => new Date(at + 7 * 3_600_000).toISOString().slice(8, 16).replace('T', ' ');
	const note = (text: string) => log.push(`${clock(Date.now())} ${text}`);
	const fail = (text: string) => { wrong.push(text); note(`!! ${text}`); };
	const reminders = chance(0.25), seen = { takes: provider.takes.length, texts: whatsapp?.sent.length ?? 0, pushes: line?.pushes.length ?? 0, jobs: new Set<string>() };
	const pushed = new Map<Push, Text>();
	if (line) line.arrives = () => chance(0.5);
	let blockedSince: number | null = null;
	const people = {
		// Of some we have a phone only: when WhatsApp can't tell them, staff do.
		guest: { guestName: 'Sample Guest', guestPhone: '+66810000001', guestEmail: (whatsapp || line) && chance(0.25) ? '' : 'guest@example.com' },
		other: { guestName: 'Other Person', guestPhone: '+66810000002', guestEmail: 'other@example.com' },
	};
	// Their own for each run: a merge is for good.
	const customers = await t.run((ctx) => Promise.all(['One', 'Two', 'Three'].map((name) => ctx.db.insert('customers', { name: `Saved Guest ${name}`, revision: 0, createdBy: 'desk@example.com', createdAt: 1, updatedAt: 1 }))));
	const merged = new Map<string, Id<'customers'>>();
	const open = () => customers.filter((id) => !merged.has(id));
	const kept = (customer: string): string => { const into = merged.get(customer); return into ? kept(into) : customer; };
	const settings = (change: (row: Awaited<ReturnType<typeof world.settings>>) => object) => t.run(async (ctx) => { const row = (await ctx.db.query('notificationSettings').first())!; await ctx.db.patch(row._id, change(row)); });
	const switchBooked = (on: boolean) => settings(({ config }) => ({ config: { ...config, messages: { ...config.messages, booked: { ...config.messages.booked, on } } } }));

	/** `without`: as if this message had not come. `then`: as far as anyone knew at that moment, before some turned out to have failed. `now`: for who had it then. */
	const heard = (visit: Visit, without?: Text, then = Infinity, now = visit.marks) => {
		// Email repeats it to whoever the text was for: staff may have corrected the email before it and the phone since.
		const was = without && visit.facts.find((fact) => fact.text === without)?.marks, same = (marks: Marks) => isSame(marks, now, kept) || was !== undefined && isSame(was, now, kept) && isSame(marks, was, kept);
		return [...visit.facts].reverse().find((fact) => same(fact.marks) && !(fact.text?.came?.as === 'failed' && fact.text.came.at < then) && !(without && fact.text === without));
	};
	/** Reads each visit as it is now, then every mail that came since: nothing about a visit changes in between. */
	async function look(): Promise<void> {
		const { rows, off, sends, emails } = await t.run(async (ctx) => ({
			sends: await ctx.db.query('whatsappSends').collect(), emails: await ctx.db.query('guestEmailDeliveries').collect(),
			rows: await Promise.all(visits.map((visit) => ctx.db.get(visit.id))),
			off: (await ctx.db.query('notificationJobs').collect()).filter((job) => job.message === 'booked').flatMap((job) => job.state === 'skipped' && job.reason === 'off' ? [{ job: job._id, id: String(job.subjectId) }]
				: job.state === 'failed' && job.tries.every((item) => item.state === 'skipped' || item.app !== 'email' && !counts(item)) ? (job.covers ?? []).filter(({ id }) => job.contactAt === undefined || job.told?.some((item) => item.id === id && item.by === undefined && item.heard === undefined)).map((item) => ({ job: `${job._id} ${item.id}`, id: String(item.id) })) : []),
		}));
		for (const [index, visit] of visits.entries()) {
			const row = rows[index]!;
			Object.assign(visit, {
				revision: row.revision ?? 0, name: row.guestName, status: row.status, start: row.start, offSince: row.cancelledAt ?? 0, unpaid: row.rangeOffer !== undefined && row.amountPaid === 0,
				marks: { customer: row.attendeeId, phone: row.guestPhone.replace(/\D/g, ''), email: row.guestEmail ?? '' }, yes: row.whatsappUpdates?.at ?? null,
				// Who booked it themselves was told who it is with.
				with: row.source === 'admin' ? '' : row.staffNameSnapshot.split(' ')[0],
			});
			visit.was.push({ from: Date.now(), on: visit.status !== 'cancelled', start: visit.start, unpaid: visit.unpaid, marks: visit.marks });
		}
		const came = [
			...(whatsapp?.sent ?? []).slice(seen.texts).filter((item) => item.text).map((item) => ({ at: item.at, item })),
			...(line?.pushes ?? []).slice(seen.pushes).map((push) => ({ at: push.at, push })),
			// The chat tells our own team of a “stop” it can't answer; that mail is no guest's.
			...provider.takes.slice(seen.takes).filter((take) => !take.mail.subject.startsWith('Guest needs help')),
		].sort((a, b) => a.at - b.at), first = texts.length;
		for (const next of came) {
			if ('item' in next) { readText(next.item, String(sends.find((send) => send._id === next.item.ours)?.jobId)); continue; }
			if ('push' in next) { readPush(next.push); continue; }
			const { mail, again } = next;
			// Asked once more, as no answer came: one email, but what it says is said to whoever has the visit by then.
			if (again) for (const line of listed(mail.text)) for (const visit of visits) { if (visit.service === line.service) visit.facts.push({ on: kindOf(mail.subject) !== 'dropped', at: line.at, with: visit.with, marks: visit.marks }); }
			else read(mail, emails.find((email) => email.sendKey === mail.key)?.createdAt ?? mail.at);
		}
		seen.takes = provider.takes.length;
		seen.texts = whatsapp?.sent.length ?? 0;
		seen.pushes = line?.pushes.length ?? 0;
		// A lost push that never got there: we can't know, so what comes next may go by it.
		for (const text of line?.unreached.splice(0) ?? []) for (const item of listedOnLine(text)) {
			for (const visit of visits) if (visit.service === item.service) visit.maybe.push({ on: kindOf(text) !== 'dropped', at: item.at, with: visit.with, marks: visit.marks });
		}
		// LINE's answer may reach us later than the message reached them.
		for (const [push, text] of pushed) if (push.acked !== undefined && !text.came) text.came = { as: 'delivered', at: push.acked };
		// The owner sends no confirmation, or no app could be asked: they know of it from booking it. Not of one in the same
		// message that puts right what they heard before: staff call them about that.
		for (const { job, id } of off) {
			const visit = visits.find((item) => item.id === id);
			if (seen.jobs.has(job) || !visit) continue;
			seen.jobs.add(job);
			if (!heard(visit)) visit.facts.push({ on: true, at: visit.start, with: visit.with, marks: visit.marks });
		}
		// Some phones say at once that it is there; of others we hear later, or never.
		for (const text of texts.slice(first)) if (whatsapp && chance(0.4)) await receipt(text, ending || chance(0.85) ? 'delivered' : 'failed');
	}
	async function receipt(text: Text, came: 'delivered' | 'read' | 'failed') {
		note(`Meta: ${text.index} ${came}`);
		await whatsapp!.receipt(text.index, came, came === 'failed' ? { errors: [{ code: 131026 }] } : {});
		text.came = { as: came, at: Date.now() };
		await look();
	}
	function readText(item: NonNullable<typeof whatsapp>['sent'][number], job: string) {
		const kind = KINDS[item.text!], lines = kind ? inOneLine(item.values) : [], text: Text = { index: whatsapp!.sent.filter((other) => other.text).indexOf(item), job, at: item.at };
		note(`   text ${text.index} ${kind} to ${item.to}: ${lines.map((line) => `${line.service} ${clock(line.at)}`).join(', ')} (${clock(item.at)})`);
		if (texts.some((other) => other.job === job)) fail('(g) one message went on WhatsApp twice');
		texts.push(text);
		if (!kind) return fail(`a text about something else: ${item.text}`);
		for (const visit of visits) {
			const line = lines.find((other) => other.service === visit.service);
			if (line && (visit.yes === null || visit.yes <= (stops.get(item.to) ?? -1))) fail(`(f) ${visit.service} has no yes that counts`);
			if (line && (visit.marks.phone !== item.to || item.values.name !== visit.name)) fail(`(d) ${visit.service} of ${visit.name} went to ${item.to}`);
		}
		judge(kind, lines, item.at, { text });
	}
	function readPush(push: Push) {
		const kind = kindOf(push.text), lines = listedOnLine(push.text), text: Text = { index: texts.length, job: push.job, at: push.at, to: push.to, ...(push.acked === undefined ? {} : { came: { as: 'delivered' as const, at: push.acked } }) };
		note(`   line ${text.index} ${kind} to ${push.to}: ${lines.map((item) => `${item.service} ${clock(item.at)}`).join(', ')} (${clock(push.at)})`);
		if (texts.some((other) => other.job === push.job)) fail('(g) one message went on LINE twice');
		texts.push(text);
		pushed.set(push, text);
		const named = visits.filter((visit) => lines.some((item) => item.service === visit.service));
		for (const visit of named) if (visit.name !== people.guest.guestName) fail(`(d) ${visit.service} of ${visit.name} went to ${push.to}`);
		if (!named.some((visit) => visit.chat?.to === push.to && visit.chat.since > (stops.get(push.to) ?? -1))) fail(`(f) nothing listed gives a LINE to ${push.to}`);
		judge(kind, lines, push.at, { text });
	}
	/** `asked`: when email's turn came, which may be some attempts before this one. */
	function read(mail: Mail, asked: number) {
		const kind = kindOf(mail.subject), copy = mail.key.includes('resend-'), lines = listed(mail.text), to = String(mail.to), before = texts.find((text) => mail.key.includes(text.job));
		note(`   mail ${copy ? 'again ' : ''}${kind} to ${to}: ${lines.map((line) => `${line.service} ${clock(line.at)}`).join(', ')} (${clock(mail.at)})`);
		for (const visit of visits) {
			if (!lines.some((item) => item.service === visit.service)) { if (mail.text.includes(visit.price) || mail.text.includes(visit.service)) fail(`(d) something of ${visit.service} shows`); continue; }
			if (visit.marks.email !== to || !mail.text.includes(visit.name) || mail.text.includes(visit.name === people.guest.guestName ? people.other.guestName : people.guest.guestName)) fail(`(d) ${visit.service} of ${visit.name} went to ${to}`);
		}
		// At the very moment the wait is over the two may cross; a failure gives email its turn at once.
		const came = before?.came && (before.came.as === 'failed' ? before.came.at <= asked : before.came.at < asked) ? before.came.as : null;
		if (before && !copy && came !== 'failed' && (came !== null || asked < before.at + WAIT)) fail(`(g) email had its turn after text ${before.index}, which ${came ?? 'could still show that it'} arrived`);
		judge(kind, lines, before?.at ?? asked, { before: came === 'failed' || came === null ? before : undefined, copy });
	}
	/**
	 * Whether each line was due, given what they heard until now, or until its first app was asked (`decided`): one on its
	 * way when an earlier one turns out to have failed still goes. `before`: the same message on WhatsApp, which this one repeats.
	 */
	function judge(kind: Kind, lines: { service: string; at: number }[], decided: number, { text, before, copy = false }: { text?: Text; before?: Text; copy?: boolean }) {
		if (!lines.length) fail('a message that lists nothing');
		for (const visit of visits) {
			const line = lines.find((item) => item.service === visit.service);
			if (!line) continue;
			// Being sent while staff put the contact right: "booked" or "moved" goes as it was written, with the time it has now.
			const written = kind === 'dropped' ? undefined : [...visit.was].reverse().find((was) => was.from <= decided)?.marks;
			const on = visit.status !== 'cancelled', known = [heard(visit, before), heard(visit, before, decided), ...(written && isSame(written, visit.marks, kept) ? [heard(visit, before, decided, written)] : []), ...visit.maybe.filter((fact) => isSame(fact.marks, visit.marks, kept))], due = known.map((last) => news(last, { on, start: visit.start, with: visit.with }));
			visit.facts.push({ on: kind !== 'dropped', at: line.at, with: visit.with, marks: visit.marks, ...(text ? { text } : {}) });
			if (visit.unpaid && kind !== 'dropped') fail(`(b) ${visit.service}: "${kind}" while its deposit is open`);
			else if (kind === 'dropped' && !known.some((last) => last?.on) && !copy) fail(`(c) ${visit.service} is called off and was never on`);
			else if (kind === 'remind' ? !on || line.at !== visit.start : !copy && !due.some((item) => item?.kind === kind && item.at === line.at)) fail(`(b) ${visit.service}: "${kind}" where ${due[0] ? `"${due[0].kind}" ${clock(due[0].at)}` : 'nothing'} was due`);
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
		const { rangeOffer, revision = 0 } = await world.appointment(visit.id);
		await admin.mutation(commands.recordAppointmentDeposit.recordAppointmentDeposit, { appointmentId: visit.id, expectedRevision: revision, offerVersion: rangeOffer!.version, method: 'cash', idempotencyKey: `pay-${seed}-${log.length}` });
	});
	const say = (visit: Visit, on: boolean) => command(`${on ? 'a yes' : 'no more yes'} for ${visit.service}`, () => admin.mutation(commands.setAppointmentWhatsapp.setAppointmentWhatsapp, { appointmentId: visit.id, on }));
	const book = async () => {
		const index = visits.length, [service, price] = SERVICES[index], at = slot(chance(0.2));
		await command(`book ${service} ${clock(at)}`, async () => {
			const same = visits.find((visit) => visit.status === 'booked' && visit.start === at);
			const { appointmentId } = await admin.mutation(commands.createAppointment.createAppointment, { serviceId: services[index], staffId: same ? otherStaffId : pick([staffId, otherStaffId]), start: at, ...people.guest });
			visits.push({ id: appointmentId, revision: 0, service, price: money(price), name: '', marks: { phone: '', email: '' }, status: '', start: 0, offSince: 0, unpaid: false, yes: null, with: '', facts: [], was: [], maybe: [] });
			// As booked by them in our LINE chat. Somebody who blocked us can't.
			if (chat && !line!.blocked && chance(0.85)) {
				await t.run((ctx) => ctx.db.patch(appointmentId, { source: 'line', chatSessionId: chat }));
				visits[index].chat = { to: LINE_CHAT, since: Date.now() };
				// The clock stands still here, and a correction in the very millisecond of the booking would not count.
				vi.setSystemTime(Date.now() + 1);
			}
			if (whatsapp && chance(0.85)) await say(visits[index], true);
		});
		if (service === DEPOSIT && visits.length > index && chance(0.8)) await pay(visits[index]);
		return true;
	};
	let paused = false, ending = false;
	/** From when to when the owner sends nothing, or no confirmations: then no app follows. */
	const quiet: { why: 'pause' | 'booked'; from: number; to: number }[] = [];
	const silent = (why: 'pause' | 'booked', on: boolean) => {
		for (const item of quiet) if (item.why === why) item.to = Math.min(item.to, Date.now());
		if (on) quiet.push({ why, from: Date.now(), to: Infinity });
	};
	const pause = async (on: boolean) => {
		silent('pause', on);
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
	/** LINE's news that they blocked us: what it took within the wait did not arrive, as far as we go by it. */
	const unfollow = async () => {
		if (blockedSince === null) return;
		note('LINE says they blocked us');
		const at = blockedSince;
		blockedSince = null;
		stops.set(LINE_CHAT, at);
		await t.mutation(internal.notifications.lineGuest.blocked, { lineUserId: LINE_CHAT, at });
		const failed = new Set((await world.jobs()).filter((job) => job.tries.some((item) => item.app === 'line' && item.code === 'guest_stopped' && item.state === 'failed')).map((job) => String(job._id)));
		for (const text of texts) if (text.to && failed.has(text.job) && text.came?.as !== 'failed') text.came = { as: 'failed', at: Date.now() };
		await look();
	};
	const link = (visit: Visit, customerId: Id<'customers'> | null) => command(`link ${visit.service} to ${customerId ? `profile ${customers.indexOf(customerId) + 1}` : 'nobody'}`, () => admin.mutation(commands.setAppointmentAttendee.setAppointmentAttendee, { ...fresh(visit), customerId, reason: 'Known guest' }));
	const off = (visit: Visit) => visit.status === 'cancelled';
	type Problem = Extract<Awaited<ReturnType<typeof admin.query<typeof api.notifications.admin.problems>>>['failed'][number], { appointments?: unknown }>;
	/** Staff tell the guest what a row of their list is about, and tick it. */
	const tell = (row: Problem) => {
		const told = row.appointments!.map((item) => ({ visit: visits.find((visit) => visit.id === item.appointmentId)!, on: row.message !== 'dropped', at: item.start }));
		return command(`staff told them "${row.message}"`, async () => {
			await admin.mutation(api.notifications.admin.contacted, { id: row.id });
			for (const { visit, on, at } of told) visit.facts.push({ on, at, marks: visit.marks });
		});
	};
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
		[1, async () => { const on = chance(0.5); note(`"booked" ${on ? 'on' : 'off'}`); silent('booked', !on); await switchBooked(on); return true; }],
		[6, () => { provider.does = pick(['accept', 'accept', 'busy', 'busy', 'refuse', 'lose']); note(`provider: ${provider.does}`); return true; }],
		...(line ? [
			[8, () => { line.does = pick(['accept', 'accept', 'lose', 'lose', 'refuse', 'used_up']); note(`LINE: ${line.does}`); return true; }],
			[1, async () => {
				if (line.blocked) return false;
				note('they block us');
				line.blocked = true;
				blockedSince = Date.now();
				// Its news is here at once, or a few minutes later.
				if (chance(0.5)) await unfollow();
				return true;
			}],
			[3, async () => { if (blockedSince === null) return false; await unfollow(); return true; }],
			[1, async () => { if (line.blocked) return false; note('stop on LINE'); await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{ eventKey: `stop-${seed}-${log.length}`, eventType: 'message', recipient: LINE_CHAT, replyToken: 'r', messageText: 'STOP', sourceType: 'user', eventTimestamp: Date.now() }] }); if (visits.some((visit) => visit.chat)) stops.set(LINE_CHAT, Date.now()); return true; }],
			[2, async () => {
				const { failed, unsure } = await admin.query(api.notifications.admin.problems, { seenOn: '2026-11-03' }), open = [...failed, ...unsure].filter((row) => 'appointments' in row);
				return open.length > 0 && await tell(pick(open));
			}],
		] satisfies [number, (visit: Visit) => Promise<boolean> | boolean][] : []),
		...(whatsapp ? [
			[6, () => { whatsapp.meta.does = pick(['accept', 'accept', 'lose', 'lose', { code: 131026 }, { code: 130429 }]); note(`Meta: ${JSON.stringify(whatsapp.meta.does)}`); return true; }],
			// Often of the one before the last: what a later one said was then decided on something they never got.
			[12, async () => { const open = texts.filter((text) => text.came?.as !== 'failed' && text.came?.as !== 'read'); if (!open.length) return false; const text = open[open.length - 2] && chance(0.6) ? open[open.length - 2] : pick(open); await receipt(text, text.came ? 'read' : pick(['delivered', 'failed', 'failed'])); return true; }],
			[3, (visit) => say(visit, visit.yes === null || chance(0.3))],
			[1, async (visit) => { note(`stop from ${visit.marks.phone}`); await whatsapp.says('STOP', visit.marks.phone); stops.set(visit.marks.phone, Date.now()); return true; }],
			[2, async () => {
				const { failed, unsure } = await admin.query(api.notifications.admin.problems, { seenOn: '2026-11-03' }), open = [...failed, ...unsure].filter((row) => 'appointments' in row);
				return open.length > 0 && await tell(pick(open));
			}],
		] satisfies [number, (visit: Visit) => Promise<boolean> | boolean][] : []),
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
	for (let left = whatsapp ? 7 + under(10) : 5 + under(8); left > 0 && !wrong.length; left--) {
		if (chance(0.5)) await pass(chance(0.6) ? 1 + under(7) : 8 + under(33));
		while (!await pick(draw)(pick(visits)));
		await look();
	}

	provider.does = 'accept';
	if (whatsapp) whatsapp.meta.does = 'accept';
	if (line) line.does = 'accept';
	note('the provider answers again');
	await unfollow();
	if (paused) await pause(false);
	const over = Date.now() + 20 * MINUTE;
	await sendHeld();
	ending = true;
	await pass(60);
	if (!wrong.length) {
		const { failed, unsure } = await admin.query(api.notifications.admin.problems, { seenOn: '2026-11-03' });
		const emails = await t.run(async (ctx) => Promise.all((await ctx.db.query('guestEmailDeliveries').collect()).filter((row) => row.state === 'failed' && row.jobId).map(async (row) => (await ctx.db.get(row.jobId!))!)));
		// Nobody calls about a booking they made themselves.
		// On LINE also one whose push may have arrived, with no email to follow it.
		const unheard = (await world.jobs()).filter((job) => job.message === 'booked' && (job.state === 'failed' || job.state === 'unsure' && job.tries.some((item) => item.app === 'line') && !job.tries.some((item) => item.app === 'email' && item.state !== 'skipped'))).flatMap((job) => job.covers ?? []);
		const toCall = [...failed, ...unsure].flatMap((row) => 'appointments' in row ? row.appointments!.map((item) => ({ id: item.appointmentId, kind: row.message, at: item.start })) : []);
		const toResend = emails.flatMap((job) => (job.covers ?? []).map((item) => ({ id: item.id, kind: job.message, at: item.at })));
		for (const { id, kind, at } of toCall) {
			const visit = visits.find((item) => item.id === id)!;
			if (kind === 'dropped' ? !off(visit) : off(visit) || visit.start !== at) fail(`(e) staff are asked to say "${kind}" ${clock(at)} of ${visit.service}`);
		}
		for (const visit of visits) {
			const last = heard(visit), text = last?.text, open = (kind: Kind, at: number) => [...toCall, ...toResend].some((item) => item.id === visit.id && item.kind === kind && item.at === at);
			const due = news(last, { on: visit.status !== 'cancelled', start: visit.start, with: visit.with });
			if (!due) {
				// Without this text they still know it: what a later one said never arrived.
				if (!last || !text || text.came || !news(heard(visit, text), { on: visit.status !== 'cancelled', start: visit.start, with: visit.with })) continue;
				const next = text.at + WAIT, atThatTime = (item: Visit) => [...item.was].reverse().find((was) => was.from <= next), then = atThatTime(visit);
				if (!then || then.on !== last.on || last.on && then.start !== last.at || then.unpaid || then.marks.email === '' || !isSame(then.marks, last.marks, kept)) continue;
				// One of several in the text had another phone or email than the rest by then: email went to the rest only.
				if (visits.some((item) => item.facts.some((fact) => fact.text === text) && (atThatTime(item)?.marks.phone !== then.marks.phone || atThatTime(item)?.marks.email !== then.marks.email))) continue;
				const listed = (['booked', 'moved', 'dropped'] as const).some((kind) => open(kind, last.at));
				// A pause ends what may have arrived, also while email still waited for its provider.
				if (last.at > next && !listed && !quiet.some(({ from, to }) => from <= next + (text.to ? WAIT : 0) && next <= to)) fail(`(h) ${visit.service}: nothing shows that text ${text.index} arrived, and no email followed`);
				continue;
			}
			// Told by staff, "booked" and "moved" come to the same: the time it has now.
			const why = open(due.kind, due.at) || due.kind !== 'dropped' && (open('booked', due.at) || open('moved', due.at)) ? 'on the staff list'
				: due.at <= Math.max(over, visit.offSince) ? 'too late'
				: visit.unpaid && visit.status !== 'cancelled' ? 'waits for its deposit'
				: due.kind === 'booked' && unheard.some((item) => item.id === visit.id && item.at === due.at) ? 'no app worked, and they booked it themselves'
				// Said already, for all we know: restored and called off again, say, after a lost “cancelled”.
				: visit.maybe.some((fact) => isSame(fact.marks, visit.marks, kept) && (due.kind === 'dropped' ? !fact.on : fact.on && fact.at === due.at)) ? 'a lost LINE push may have said it' : null;
			if (why) { met.set(why, (met.get(why) ?? 0) + 1); note(`${visit.service}: "${due.kind}" is missing, ${why}`); }
			else fail(`(a) ${visit.service}: the guest never heard "${due.kind}" ${clock(due.at)}`);
		}
	}
}

it.each([
	{ apps: 'by email', mode: 'email' as const, usual: '1-200' }, { apps: 'on WhatsApp first, then by email', mode: 'whatsapp' as const, usual: '1-100' },
	{ apps: 'on LINE first, then by email', mode: 'line' as const, usual: '1-60' },
])('every guest knows how their appointments are, and hears nothing twice: $apps', { timeout: Math.max(120_000, (seeds('1-200')[1] - seeds('1-200')[0]) * 2_000) }, async ({ mode, usual }) => {
	const broken: string[] = [], met = new Map<string, number>(), [from, to] = seeds(usual);
	let world: World | null = null;
	for (let seed = from; seed <= to; seed++) {
		if ((seed - from) % RUNS_A_WORLD === 0) { closeResort(); openResort(); world = await newWorld(mode); }
		const { t, provider, whatsapp, line } = world!, begin = start + ((seed - from) % RUNS_A_WORLD) * 2 * DAY_MS;
		vi.setSystemTime(begin);
		provider.does = 'accept';
		if (whatsapp) { whatsapp.meta.does = 'accept'; await whatsapp.readTexts(); }
		if (line) Object.assign(line, { does: 'accept', blocked: false, pushes: [], unreached: [], taken: new Set(), tried: new Map() });
		const found = await run(world!, seed, begin, met);
		if (found) broken.push(found);
		await t.run(async (ctx) => {
			for (const table of ['notificationJobs', 'guestEmailDeliveries', 'appointments', 'appointmentPayments', 'recordChanges', 'whatsappSends', 'staffSends', 'channelEvents', 'messages', 'notificationStops'] as const) for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
			const row = (await ctx.db.query('notificationSettings').first())!;
			await ctx.db.patch(row._id, { config: { ...row.config, messages: { ...row.config.messages, booked: { ...row.config.messages.booked!, on: true } } } });
		});
	}
	if (process.env.NEWS_SEEDS) process.stderr.write(`${to - from + 1} runs, ${broken.length} broken; missing with a reason: ${JSON.stringify(Object.fromEntries(met))}\n`);
	expect(broken.length ? `${broken.length} broken: ${broken.map((text) => text.slice(0, text.indexOf('\n'))).slice(0, 40).join('\n')}\n\n${broken.slice(0, 3).join('\n\n')}` : '').toBe('');
});
