import { describe, expect, it } from 'vitest';
import { contactAt, groupByDay, nextMove, outcome, schedule, staffTime, type Happening, type MessageRule, type Plan, type RouteOptions, type TimingRules, type Try } from './rules';
import { zoneOffset } from './zones';

/** The timing and app-order rules, with every case of the plan's working sample. Times are on the resort's clock. */
const HOUR = 3_600_000;
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
const rules = (x: Partial<TimingRules> = {}): TimingRules => ({ clock: 'guest', gap: 2, quiet: { on: true, from: '21:00', to: '08:00' }, ...x });
const before: MessageRule = { id: 'before', kind: 'before', late: 'soon', night: 'move', on: true, times: [{ n: 3, unit: 'day', at: '09:00' }] };
const arrive: MessageRule = { ...before, id: 'arrive', times: [{ n: 0, unit: 'day', at: '09:00' }] };
const after: MessageRule = { id: 'after', kind: 'after', night: 'move', on: true, times: [{ n: 1, unit: 'day', at: '09:00' }] };
const remind: MessageRule = { id: 'remind', kind: 'before', late: 'skip', night: 'move', on: true, times: [{ n: 1, unit: 'day', at: '10:00' }, { n: 2, unit: 'hour' }] };
const now: MessageRule = { id: 'now', kind: 'now', on: true, night: 'send' };
const change: MessageRule = { id: 'change', kind: 'if', change: true, on: true, night: 'send' };
const villa: Happening = { booked: at(2026, 12, 28, 14, 10), start: at(2027, 1, 8, 14), end: at(2027, 1, 11, 11) };
const spa: Happening = { booked: at(2026, 12, 30, 10), start: at(2027, 1, 2, 14), end: at(2027, 1, 2, 15), here: true };
const go = (msgs: MessageRule[], ev: Happening, r = rules(), tz = 0) => schedule(msgs, ev, r, tz).map((x) => x.due);
const one = (...args: Parameters<typeof schedule>) => schedule(...args)[0];

describe('when a message goes', () => {
	it.each<[string, MessageRule[], Happening, TimingRules, number, (number | null)[]]>([
		['on time, resort clock', [before], villa, rules(), 0, [at(2027, 1, 5, 9)]],
		['London 09:00 is 16:00 here', [before], villa, rules(), -7, [at(2027, 1, 5, 16)]],
		['New York 09:00 is 21:00 here, so 08:00 there and 20:00 here', [before], villa, rules(), -12, [at(2027, 1, 5, 20)]],
		['Tokyo 09:00 is 07:00 here, so 10:00 there and 08:00 here', [before], villa, rules(), 2, [at(2027, 1, 5, 8)]],
		['from London, books in Bangkok at 23:00: not at 01:00, but when both places are awake', [before], { ...villa, booked: at(2027, 1, 5, 23) }, rules(), -7, [at(2027, 1, 6, 15)]],
		['resort clock rule', [before], villa, rules({ clock: 'resort' }), -7, [at(2027, 1, 5, 9)]],
		['arrival day is resort time', [arrive], villa, rules(), -7, [at(2027, 1, 8, 9)]],
		['New York: arrival day is still resort time', [arrive], villa, rules(), -12, [at(2027, 1, 8, 9)]],
		['23:00 in New York is already arrival day here, in the daytime', [{ ...arrive, times: [{ n: 1, unit: 'day', at: '23:00' }] }], villa, rules(), -12, [at(2027, 1, 8, 11)]],
		['booked late: 10:00 here is 22:00 there, so it waits for their morning', [before], { ...villa, booked: at(2027, 1, 7, 8) }, rules(), -12, [at(2027, 1, 7, 20)]],
		['after they leave, their own clock', [after], villa, rules(), -7, [at(2027, 1, 12, 16)]],
		['Tokyo 09:00 is 07:00 here, so 08:00', [after], villa, rules(), 2, [at(2027, 1, 12, 8)]],
		['day before: 2 hours after booking', [before], { ...villa, booked: at(2027, 1, 7, 16, 20) }, rules(), 0, [at(2027, 1, 7, 18, 20)]],
		['late evening: waits for morning', [before], { ...villa, booked: at(2027, 1, 7, 22) }, rules(), 0, [at(2027, 1, 8, 8)]],
		['no hour left', [before], { ...villa, booked: at(2027, 1, 8, 11, 30) }, rules(), 0, [null]],
		['only the later one', [before, arrive], { ...villa, booked: at(2027, 1, 8, 10, 30) }, rules(), 0, [null, at(2027, 1, 8, 12, 30)]],
		['an off message does not push another out', [before, { ...arrive, on: false }], { ...villa, booked: at(2027, 1, 8, 10, 30) }, rules(), 0, [at(2027, 1, 8, 12, 30), at(2027, 1, 8, 12, 30)]],
		['two reminders for a massage', [remind], spa, rules(), 0, [at(2027, 1, 1, 10), at(2027, 1, 2, 12)]],
		['booked the evening before: only the second', [remind], { ...spa, booked: at(2027, 1, 1, 19, 40) }, rules(), 0, [null, at(2027, 1, 2, 12)]],
		['booked an hour before: none', [remind], { ...spa, booked: at(2027, 1, 2, 13) }, rules(), 0, [null, null]],
	])('%s', (_name, msgs, ev, r, tz, expected) => {
		expect(go(msgs, ev, r, tz)).toEqual(expected);
	});

	it('says why it moved or does not go', () => {
		expect(one([before], villa, rules(), 2).note).toBe('day_in_both');
		expect(one([before, arrive], { ...villa, booked: at(2027, 1, 8, 10, 30) }, rules())).toMatchObject({ due: null, note: 'other_goes', by: 'arrive' });
		expect(one([before], { ...villa, booked: at(2027, 1, 7, 16, 20) }, rules()).note).toBe('booked_late');
		expect(one([before], { ...villa, booked: at(2027, 1, 7, 22) }, rules()).note).toBe('after_night');
		expect(one([before], { ...villa, booked: at(2027, 1, 8, 11, 30) }, rules()).note).toBe('too_late');
		expect(schedule([remind], { ...spa, booked: at(2027, 1, 1, 8, 30) }, rules()).map((x) => x.note)).toEqual(['too_close', undefined]);
		expect(one([remind], { ...spa, booked: at(2027, 1, 1, 19, 40) }, rules()).note).toBe('after_its_time');
		expect(one([{ ...before, need: () => 'nothing_to_ask' }], villa, rules())).toMatchObject({ due: null, planned: at(2027, 1, 5, 9), note: 'nothing_to_say', need: 'nothing_to_ask' });
	});

	it('is daytime in both places from 12 time zones, for any set hour', () => {
		const hour = (t: number) => new Date(t).getUTCHours();
		for (const tz of [-17, -15, -12, -10, -7, -6, -3, -1, 1, 2, 4, 6]) for (const h of ['00:00', '06:30', '09:00', '12:00', '17:00', '20:30', '23:00']) for (const m of [before, after]) {
			const x = one([{ ...m, times: [{ n: 3, unit: 'day', at: h }] }], villa, rules(), tz);
			for (const t of [x.due!, x.due! + tz * HOUR]) expect(hour(t) >= 8 && hour(t) < 21, `${m.id} ${h} tz ${tz}: ${new Date(t).toISOString()}`).toBe(true);
		}
	});

	it('follows a zone through its summer-time change', () => {
		// 09:00 in London on Sat 27 March 2027 is 16:00 here; clocks go forward on the 28th, so on Mon 29 it is 15:00.
		const london = (t: number) => (zoneOffset('Europe/London', t - 7 * HOUR) - 420) / 60;
		const stay = (d: number): Happening => ({ booked: at(2027, 3, 1, 12), start: at(2027, 3, d, 14), end: at(2027, 4, 5, 11) });
		expect(one([before], stay(30), rules(), london)).toMatchObject({ due: at(2027, 3, 27, 16), off: -7 });
		expect(one([before], stay(32), rules(), london)).toMatchObject({ due: at(2027, 3, 29, 15), off: -6 });
	});

	it('goes again for the new date of a moved stay', () => {
		const moved = { ...villa, moved: { at: at(2027, 1, 6, 11), start: at(2027, 1, 12, 14), end: at(2027, 1, 15, 11) } };
		expect(schedule([now, before, change, after], moved, rules()).map((x) => [x.m.id, x.due])).toEqual([
			['now', villa.booked], ['before', at(2027, 1, 5, 9)], ['before', at(2027, 1, 9, 9)], ['change', at(2027, 1, 6, 11)], ['after', at(2027, 1, 16, 9)],
		]);
	});

	it('sends an early massage’s reminder the evening before', () => {
		const dawn = { ...spa, start: at(2027, 1, 2, 8, 30), end: at(2027, 1, 2, 9, 30) };
		expect(schedule([remind], dawn, rules()).map((x) => [x.due, x.note])).toEqual([[at(2027, 1, 1, 10), undefined], [at(2027, 1, 1, 19), 'before_night']]);
		expect(go([{ ...remind, night: 'send' }], dawn)[1]).toBe(at(2027, 1, 2, 6, 30));
		expect(go([remind], dawn, rules({ quiet: { on: false, from: '21:00', to: '08:00' } }))[1]).toBe(at(2027, 1, 2, 6, 30));
		expect(go([remind], { ...dawn, booked: at(2027, 1, 1, 20, 45) })).toEqual([null, null]);
	});

	it('uses the guest’s clock for a massage only before they arrive', () => {
		const first = { booked: at(2026, 12, 28, 14, 10), start: at(2027, 1, 8, 16), end: at(2027, 1, 8, 17), from: at(2027, 1, 8, 14), to: at(2027, 1, 11, 11) };
		expect(go([remind], first, rules(), -7)).toEqual([at(2027, 1, 7, 17), at(2027, 1, 8, 14)]);
		expect(go([remind], { ...first, start: at(2027, 1, 9, 16), end: at(2027, 1, 9, 17) }, rules(), -7)).toEqual([at(2027, 1, 8, 10), at(2027, 1, 9, 14)]);
	});

	it('makes one event of a person’s appointments on one day', () => {
		const ap = (h: number, d = 2, who = 'emma') => ({ ...spa, who, start: at(2027, 1, d, h), end: at(2027, 1, d, h + 1) });
		const days = groupByDay([ap(15), ap(10), ap(13), ap(11, 3), ap(10, 2, 'jack')]);
		expect(days.map((e) => [e.who, new Date(e.start).getUTCDate(), e.list?.length ?? 1])).toEqual([['emma', 2, 3], ['jack', 2, 1], ['emma', 3, 1]]);
		expect(go([remind], days[0])).toEqual([at(2027, 1, 1, 10), at(2027, 1, 2, 8)]);
	});

	it('sends nothing from before the switch', () => {
		const old = { ...villa, booked: at(2026, 12, 1, 10), since: at(2027, 1, 6, 10) };
		const rows = schedule([now, before, arrive, after], old, rules());
		expect(rows.map((x) => x.due)).toEqual([null, null, at(2027, 1, 8, 9), at(2027, 1, 12, 9)]);
		expect(rows[1]).toMatchObject({ note: 'before_start', planned: at(2027, 1, 5, 9) });
	});

	it('holds a staff message until morning unless it can’t wait', () => {
		const { quiet } = rules(), day = (h: number, mi: number) => at(2027, 1, 1, h, mi);
		expect(staffTime({ night: 'move' }, day(2, 15), quiet)).toBe(day(8, 0));
		expect(staffTime({ night: 'send' }, day(2, 15), quiet)).toBe(day(2, 15));
		expect(staffTime({ night: 'move' }, day(14, 10), quiet)).toBe(day(14, 10));
		expect(staffTime({ night: 'move', at: '18:00' }, day(14, 10), quiet)).toBe(day(18, 0));
	});
});

describe('which app', () => {
	type App = 'whatsapp' | 'email' | 'line' | 'sms';
	const noon = at(2027, 1, 5, 12);
	const plan: Plan<App> = { order: ['line', 'whatsapp', 'email', 'sms'], use: { line: 'turn', whatsapp: 'turn', email: 'turn', sms: 'never' } };
	const all = { line: true, whatsapp: true, email: true, sms: true };
	const emma: App[] = ['whatsapp', 'email'];
	type Case = Partial<RouteOptions<App>> & { due?: number; silent?: App[] };
	/** Plays a message through. `has`: apps this guest can be reached on; `silent`: apps that take it but never say it arrived. */
	function route(p: Plan<App>, has: App[], { due = noon, silent = [], ...x }: Case = {}) {
		const tells = (app: App) => app === 'whatsapp';
		const opts: RouteOptions<App> = { allowed: all, ownFirst: true, wait: 30, tells, quiet: rules().quiet, night: 'move', ...x };
		const tries: Try<App>[] = [];
		for (let t = due, step = 0; step < 20; step++) {
			const move = nextMove(p, tries, opts, t);
			if (move.do === 'end') return { tries: tries.map((y) => [y.app, y.state, ...(y.state === 'skipped' ? [] : [y.at])]), apps: tries.map((y) => y.app), end: outcome(tries, tells), t };
			if (move.do === 'wait') t = move.until;
			else if (move.do === 'skip') tries.push({ app: move.app, at: t, state: 'skipped', code: move.code });
			else {
				t = move.at;
				tries.push({ app: move.app, at: t, state: !has.includes(move.app) ? 'skipped' : silent.includes(move.app) ? 'sent' : tells(move.app) ? 'delivered' : 'sent' });
			}
		}
		throw new Error('never ends');
	}
	const quietApp: Case = { silent: ['whatsapp'] };

	it('stops at the first app that works', () => {
		expect(route(plan, emma)).toMatchObject({ tries: [['line', 'skipped'], ['whatsapp', 'delivered', noon]], end: 'sent' });
	});
	it('goes on after the wait time, and each try has its time', () => {
		expect(route(plan, emma, quietApp).tries).toEqual([['line', 'skipped'], ['whatsapp', 'sent', noon], ['email', 'sent', noon + HOUR / 2]]);
	});
	it('does not repeat it when the rule is not to wait', () => {
		expect(route(plan, emma, { ...quietApp, wait: 0 })).toMatchObject({ apps: ['line', 'whatsapp'], end: 'unsure' });
	});
	it('uses only allowed apps', () => {
		expect(route(plan, emma, { allowed: { line: true, email: true } }).apps).toEqual(['line', 'email']);
	});
	it('sends an every-time app whatever the others do', () => {
		expect(route({ ...plan, use: { ...plan.use, email: 'every' } }, emma)).toMatchObject({ apps: ['email', 'line', 'whatsapp'], end: 'sent' });
	});
	it('starts with the app they booked from, unless told not to', () => {
		const has: App[] = ['whatsapp', 'line'];
		expect(route(plan, has, { own: 'whatsapp' }).apps).toEqual(['whatsapp']);
		expect(route(plan, has, { own: 'whatsapp', ownFirst: false }).apps).toEqual(['line']);
		expect(route(plan, has, { own: 'sms' }).apps).toEqual(['line']);
	});

	const late = at(2027, 1, 5, 20, 45), three: App[] = ['whatsapp', 'line', 'email'];
	const waFirst: Plan<App> = { ...plan, order: ['whatsapp', 'line', 'email', 'sms'] };
	it('lets the next app wait out the night in both places, but not email', () => {
		expect(route(waFirst, three, { ...quietApp, due: late }).tries[1]).toEqual(['line', 'sent', at(2027, 1, 6, 8)]);
		expect(route(waFirst, three, { ...quietApp, due: at(2027, 1, 5, 20, 30), tz: -12 }).tries[1]).toEqual(['line', 'sent', at(2027, 1, 6, 8)]);
		expect(route(plan, emma, { ...quietApp, due: late }).tries[2]).toEqual(['email', 'sent', late + HOUR / 2]);
		expect(route(waFirst, three, { ...quietApp, due: late, night: 'send' }).tries[1]).toEqual(['line', 'sent', late + HOUR / 2]);
	});
	it('leaves out an app there is no time left for', () => {
		expect(route(waFirst, three, { ...quietApp, due: late, last: at(2027, 1, 6, 7) }).tries.slice(1)).toEqual([['line', 'skipped'], ['email', 'sent', late + HOUR / 2]]);
	});
	it('waits for an answer still to come before it ends or goes on', () => {
		const opts: RouteOptions<App> = { allowed: all, ownFirst: true, wait: 30, tells: () => false, quiet: rules().quiet, night: 'move' };
		expect(nextMove(waFirst, [{ app: 'whatsapp', at: noon, state: 'sending' }], opts, noon)).toEqual({ do: 'wait', until: Infinity });
		expect(nextMove({ ...waFirst, use: { ...waFirst.use, email: 'every' } }, [{ app: 'email', at: noon, state: 'sending' }, { app: 'whatsapp', at: noon, state: 'delivered' }], opts, noon)).toEqual({ do: 'wait', until: Infinity });
		// The provider never answered: it may have gone out, so the next app waits its turn like after any silence.
		const unsure: Try<App>[] = [{ app: 'whatsapp', at: noon, state: 'unsure' }];
		expect(nextMove(waFirst, unsure, opts, noon + 1)).toEqual({ do: 'wait', until: noon + HOUR / 2 });
		expect(nextMove(waFirst, unsure, { ...opts, wait: 0 }, noon + HOUR)).toEqual({ do: 'end' });
	});
	it('says when staff should contact a guest no app reached', () => {
		const { quiet } = rules(), none = route(plan, [], { due: at(2027, 1, 5, 23) });
		expect(none.end).toBe('failed');
		expect(contactAt(none.t, quiet)).toBe(at(2027, 1, 6, 8));
		expect(contactAt(at(2027, 1, 5, 21), quiet, -12), 'New York: 08:00 here is 20:00 there').toBe(at(2027, 1, 6, 8));
		expect(contactAt(at(2027, 1, 5, 9), quiet, -7), 'London wakes at 15:00 here').toBe(at(2027, 1, 5, 15));
		expect(contactAt(at(2027, 1, 5, 14, 10), quiet, 0), 'same clock: right away').toBe(at(2027, 1, 5, 14, 10));
		expect(contactAt(at(2027, 1, 5, 9), quiet, -7, at(2027, 1, 5, 10)), 'too late to wait').toBe(at(2027, 1, 5, 9));
	});
});
