// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../shared/guestProfileOptions';
import { resortTodayIso } from '../shared/time';
import { recordTestGuest } from '../testing/messages.test-support';
import { appointment, at, clock, DATE, emptySpa, NOW } from '../testing/spaDb.test-support';
import { seedTestBranch } from '../testing/staff.test-support';
import { freeTimesText } from './private/freeTimes';
import { FREE_TIMES_COPY } from './private/freeTimesCopy';

/** "Send free times": three times and the words for the reply box, and the massage booked from them. */
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const MIN = 60_000;
type Access = Doc<'staffGrants'>['customerAccess'];
let keys = 0;
const newKey = () => `chat-times-${++keys}-save`;

async function world(chat: Partial<Doc<'conversations'>> = {}) {
	const spa = await emptySpa(), dao = await spa.therapist('Dao', '12:00', '18:00'), serviceId = await spa.service('Thai massage', [dao]);
	const sessionId = await spa.t.run(ctx => ctx.db.insert('conversations', { channel: 'web', createdAt: NOW, ...chat }));
	const offer = (more: { people?: number; from?: string; starts?: number[]; after?: number; durationMin?: number; serviceId?: Id<'services'> } = {}, by = spa.admin) => by.query(api.services.chatTimes.offer, { sessionId, serviceId, durationMin: 60, people: 1, from: DATE, ...more });
	const person = async (name: string, access?: Access, { branch, role = 'manager' }: { branch?: string; role?: 'manager' | 'cashier' } = {}) => {
		const email = `${name}@example.com`;
		await spa.t.run(async ctx => { await ctx.db.insert('staffGrants', { email, tokenIdentifier: email, role, branchIds: [await seedTestBranch(ctx, branch)], ...(access ? { customerAccess: access } : {}), createdAt: NOW, updatedAt: NOW, updatedByEmail: 'admin@example.com' }); });
		return spa.t.withIdentity({ email, emailVerified: true, tokenIdentifier: email }) as never as typeof spa.admin;
	};
	return { ...spa, dao, serviceId, sessionId, offer, person };
}
const when = (starts: readonly number[]) => starts.map(start => `${resortTodayIso(start).slice(-2)} ${clock(start)}`);
const book = (s: Awaited<ReturnType<typeof world>>, start: string, staffId: Id<'staff'> = s.dao) => appointment(s.t, { staffId, serviceId: s.serviceId, start: at(start), end: at(start) + 60 * MIN, blockedUntil: at(start) + 75 * MIN, guestName: 'Lena Sample' });

describe('the times', () => {
	it('three over the day and the days after, with every free start to choose from instead', async () => {
		const s = await world();
		await book(s, '14:00');
		const answer = (await s.offer())!;
		expect([when(answer.starts), answer.gone, answer.problem, answer.locale]).toEqual([['25 12:00', '25 15:15', '26 12:00'], [], null, null]);
		expect(answer.days.map(day => day.date)).toEqual(['2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01']);
		expect([answer.days[0].starts.length, clock(answer.days[0].starts[0]), clock(answer.days[0].starts[10])]).toEqual([11, '12:00', '16:45']);
		// In English as nothing says otherwise. Nobody of the spa, and no other guest, is in it.
		expect(answer.text).toBe('Thai massage, 60 minutes, for one person: ฿1,500.\nFree right now:\n• Fri, Sep 25, 2026 · 12:00\n• Fri, Sep 25, 2026 · 15:15\n• Sat, Sep 26, 2026 · 12:00\nTell us what suits you.');
	});
	it('the ones staff chose: in order, once each, and without those taken since', async () => {
		const s = await world();
		const chosen = [at('16:00'), at('12:30'), at('16:00')];
		expect(await s.offer({ starts: chosen })).toMatchObject({ starts: [at('12:30'), at('16:00')], gone: [] });
		await book(s, '15:30');
		const answer = (await s.offer({ starts: chosen }))!;
		expect(answer).toMatchObject({ starts: [at('12:30'), at('16:00')], gone: [at('16:00')] });
		expect(answer.text).toContain('12:30');
		expect(answer.text).not.toContain('16:00');
		// All of them gone: no words to send.
		expect(await s.offer({ starts: [at('16:00')] })).toMatchObject({ gone: [at('16:00')], text: null });
		// One that is over by now is as gone as a taken one.
		vi.setSystemTime(at('12:40'));
		expect(await s.offer({ starts: [at('12:30')] })).toMatchObject({ gone: [at('12:30')], text: null });
	});
	it('asked anew once the first are over by the page’s clock: none of them is there', async () => {
		const s = await world(), first = (await s.offer())!, later = (await s.offer({ after: at('15:20') }))!;
		expect(when(first.starts)).toEqual(['25 12:00', '25 14:00', '25 16:00']);
		expect([when(later.starts)[0], clock(later.days[0].starts[0])]).toEqual(['25 16:30', '15:30']);
		// A clock that is behind shows nothing that is over.
		vi.setSystemTime(at('15:20'));
		expect(await s.offer({ after: at('09:00') })).toEqual(later);
	});
	it('with the beds as for a guest who books online', async () => {
		const s = await world(), mali = await s.therapist('Mali', '12:00', '18:00');
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { staffIds: [s.dao, mali] }));
		await book(s, '12:00');
		const first = async () => clock((await s.offer())!.days[0].starts[0]);
		await s.setRules({ beds: 1, whenBedsFull: 'warn' });
		expect(await first()).toBe('12:00');
		for (const whenBedsFull of ['warn_hide_online', 'never'] as const) { await s.setRules({ beds: 1, whenBedsFull }); expect(await first()).toBe('13:15'); }
	});
	it('says what is wrong, and asks for a sound question', async () => {
		const s = await world(), old = await s.service('Old massage', [s.dao], { status: 'archived' });
		expect(await s.offer({ serviceId: old })).toMatchObject({ problem: 'Service unavailable', starts: [], days: [], text: null });
		expect(await s.offer({ durationMin: 75 })).toMatchObject({ problem: 'This duration is no longer offered. Choose another length.', text: null });
		expect(await s.offer({ people: 2 })).toMatchObject({ problem: null, starts: [], days: [], text: null });
		for (const people of [0, 1.5, 5]) await expect(s.offer({ people })).rejects.toThrow('Choose 1 to 4 people');
		await expect(s.offer({ starts: [1, 2, 3, 4] })).rejects.toThrow('Choose up to 3 times');
		await expect(s.offer({ from: '2026-02-30' })).rejects.toThrow();
		await s.t.run(ctx => ctx.db.delete(s.sessionId));
		expect([await s.offer(), await s.admin.query(api.services.chatTimes.guest, { sessionId: s.sessionId })]).toEqual([null, null]);
	});
	it('in the language the guest writes, and in no other', async () => {
		const s = await world();
		await recordTestGuest(s.t, { sessionId: s.sessionId, content: 'สวัสดีค่ะ มีนวดว่างไหมคะ' });
		const answer = (await s.offer())!;
		expect(answer.locale).toBe('th');
		expect(answer.text).toContain('เวลาที่ว่างตอนนี้');
		expect(await s.admin.query(api.services.chatTimes.guest, { sessionId: s.sessionId })).toEqual({ name: '', email: '', phone: '', language: 'th' });
	});
});

describe('the words', () => {
	const service = { name: 'Thai massage', currency: 'THB' }, option = { durationMin: 90, price: 170_000 };
	// Tomorrow, next month and next year as seen from New Year's Eve, and a time in the summer.
	const starts = [at('09:15', '2026-12-31'), at('21:00', '2027-01-01'), at('12:00', '2027-02-28')];
	it.each(MESSAGE_LANGUAGES.map(locale => [locale]))('%s: one person, two, a range, nothing left open and no English left', (locale: MessageLanguage) => {
		const one = freeTimesText(locale, { service, option, people: 1, starts }), two = freeTimesText(locale, { service, option, people: 2, starts: starts.slice(0, 1) });
		const ranged = freeTimesText(locale, { service, option: { durationMin: 60, price: 90_000, rangedPrice: { minimum: 90_000, maximum: 150_000, deposit: 0, conditions: '' } }, people: 2, starts });
		for (const text of [one, two, ranged]) {
			expect(text).not.toMatch(/[{}]|undefined|null|NaN|Invalid/);
			expect(text.split('\n').every(line => line.trim() === line && line)).toBe(true);
			if (locale !== 'en') expect(text.replaceAll(service.name, '')).not.toMatch(/\b(Free right now|Tell us|for one|people|in total)\b/);
		}
		expect(one).toContain('1,700');
		expect([two.includes('3,400'), ranged.includes('1,800'), ranged.includes('3,000')]).toEqual([true, true, true]);
		expect([...one.matchAll(/^• .+ · (\d\d:\d\d)$/gm)].map(([, time]) => time)).toEqual(['09:15', '21:00', '12:00']);
		// The year in the years of that language: two of them, over New Year.
		expect(new Set([...one.matchAll(/(20|25)\d\d/g)].map(([year]) => year)).size).toBe(2);
		if (locale !== 'en') expect(one).not.toBe(freeTimesText('en', { service, option, people: 1, starts }));
		expect(Object.keys(FREE_TIMES_COPY[locale]).sort()).toEqual(['massage', 'more', 'one']);
	});
	it('a name that says the minutes isn’t told them twice; another number in it is no length', () => {
		const line = (name: string, durationMin: number) => freeTimesText('en', { service: { name, currency: 'THB' }, option: { durationMin, price: 1_00 }, people: 1, starts: [] }).split('\n')[0];
		expect([line('Foot massage 45 min', 45), line('Foot massage 45 min', 60), line('Hot stone 190', 90)]).toEqual(['Foot massage 45 min, for one person: ฿1.', 'Foot massage 45 min, 60 minutes, for one person: ฿1.', 'Hot stone 190, 90 minutes, for one person: ฿1.']);
	});
});

describe('who may', () => {
	it('only who may do both: answer chats and book a massage', async () => {
		const s = await world(), ask = async (by: typeof s.admin) => {
			const save = { key: newKey(), start: at('12:00'), chatSessionId: s.sessionId, people: [{ serviceId: s.serviceId, staffId: s.dao, guestName: 'Maya', guestPhone: '+66810000021' }] };
			const said = [];
			const form = { ...save.people[0], start: at('16:00'), chatSessionId: s.sessionId };
			for (const asked of [() => s.offer({}, by), () => by.query(api.services.chatTimes.guest, { sessionId: s.sessionId }), () => by.mutation(api.services.commands.bookTogether.bookTogether, save), () => by.mutation(api.services.commands.createAppointment.createAppointment, form)]) said.push(await asked().then(() => 'yes', (error: Error) => error.message));
			return said;
		};
		const nobody = expect.stringMatching(/Not authorized|access/i);
		expect(await ask(await s.person('bookonly', ['book', 'money']))).toEqual([nobody, nobody, nobody, nobody]);
		expect(await ask(await s.person('chatonly', ['openAll', 'money']))).toEqual([nobody, nobody, nobody, nobody]);
		expect(await ask(await s.person('elsewhere', undefined, { branch: 'city' }))).toEqual([nobody, nobody, nobody, nobody]);
		expect(await ask(await s.person('therapist', ['care', 'treat'], { role: 'cashier' }))).toEqual([nobody, nobody, nobody, nobody]);
		expect(await ask(await s.person('checkout', undefined, { role: 'cashier' }))).toEqual([nobody, nobody, nobody, nobody]);
		expect(await ask(s.t.withIdentity({ email: 'nobody@example.com', emailVerified: true, tokenIdentifier: 'nobody' }) as never as typeof s.admin)).toEqual([nobody, nobody, nobody, nobody]);
		expect(await s.t.run(ctx => ctx.db.query('appointments').collect())).toEqual([]);
		expect(await ask(await s.person('both', ['openAll', 'book']))).toEqual(['yes', 'yes', 'yes', 'yes']);
		// Who may book but not read chats still books as before.
		const bookOnly = s.t.withIdentity({ email: 'bookonly@example.com', emailVerified: true, tokenIdentifier: 'bookonly@example.com' });
		await bookOnly.mutation(api.services.commands.bookTogether.bookTogether, { key: newKey(), start: at('14:00'), people: [{ serviceId: s.serviceId, staffId: s.dao, guestName: 'Leo', guestPhone: '' }] });
	});
});

describe('booked from a chat', () => {
	it('who the chat is with, and the phone a WhatsApp chat comes from', async () => {
		const guest = async (chat: Partial<Doc<'conversations'>>) => { const s = await world(chat); return s.admin.query(api.services.chatTimes.guest, { sessionId: s.sessionId }); };
		expect(await guest({ visitorName: 'Maya Lin', visitorEmail: 'maya@example.com', visitorPhone: '+66810000021', browserLanguage: 'de-DE' })).toEqual({ name: 'Maya Lin', email: 'maya@example.com', phone: '+66810000021', language: 'de' });
		expect(await guest({ channel: 'whatsapp', visitorContactHandle: '+66810000022' })).toEqual({ name: '', email: '', phone: '+66810000022' });
		expect(await guest({ channel: 'instagram', visitorContactHandle: 'maya.lin' })).toEqual({ name: '', email: '', phone: '' });
	});
	it('says nothing of a guest who is being erased', async () => {
		const s = await world({ visitorName: 'Maya Lin', visitorPhone: '+66810000021' }), guest = () => s.admin.query(api.services.chatTimes.guest, { sessionId: s.sessionId });
		const customerId = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Maya Lin', createdBy: 'test', createdAt: NOW, updatedAt: NOW }));
		await s.t.run(ctx => ctx.db.patch(s.sessionId, { customerId }));
		expect(await guest()).toMatchObject({ name: 'Maya Lin', phone: '+66810000021' });
		await s.t.run(ctx => ctx.db.patch(customerId, { erasingAt: NOW }));
		expect(await guest()).toBeNull();
	});
	it('the booking keeps the chat where there is a name and a phone; the others are booked without it; once, however often it is asked', async () => {
		const s = await world(), mali = await s.therapist('Mali', '12:00', '18:00');
		await s.t.run(ctx => ctx.db.patch(s.serviceId, { staffIds: [s.dao, mali] }));
		const save = { key: newKey(), start: at('12:00'), chatSessionId: s.sessionId, people: [{ serviceId: s.serviceId, staffId: s.dao, guestName: 'Maya Lin', guestPhone: '+66810000021' }, { serviceId: s.serviceId, staffId: mali, guestName: '', guestPhone: '' }] };
		for (let i = 0; i < 2; i++) await s.admin.mutation(api.services.commands.bookTogether.bookTogether, save);
		const rows = await s.t.run(ctx => ctx.db.query('appointments').collect());
		expect(rows.map(row => [row.guestName, row.chatSessionId ?? null, row.source])).toEqual([['Maya Lin', s.sessionId, 'admin'], [rows[1].guestName, null, 'admin']]);
	});
	it('the full form keeps the chat too; a chat that was deleted meanwhile is kept with neither, and the massage is booked', async () => {
		const s = await world(), person = { serviceId: s.serviceId, staffId: s.dao, guestName: 'Maya Lin', guestPhone: '+66810000021' }, chatSessionId = s.sessionId;
		const form = (start: string) => s.admin.mutation(api.services.commands.createAppointment.createAppointment, { ...person, start: at(start), chatSessionId });
		await form('12:00');
		await s.t.run(ctx => ctx.db.delete(chatSessionId));
		await form('14:00');
		await s.admin.mutation(api.services.commands.bookTogether.bookTogether, { key: newKey(), start: at('16:00'), chatSessionId, people: [person] });
		const rows = await s.t.run(ctx => ctx.db.query('appointments').collect());
		expect(rows.map(row => [clock(row.start), row.chatSessionId ?? null])).toEqual([['12:00', s.sessionId], ['14:00', null], ['16:00', null]]);
	});
});
