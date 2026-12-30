/**
 * When a message goes out, and through which app. Pure: the engine and the settings screen use the same
 * answers. Every time here is on the resort's clock: UTC fields read as resort time (clock.ts). A guest's
 * own clock is resort time plus their `Zone` hours.
 */
const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export type Quiet = { on: boolean; from: string; to: string };
/** `clock`: whose clock a set time is on while the guest isn't here. `gap`: hours between two messages to one person. */
export type TimingRules = { clock: 'guest' | 'resort'; gap: number; quiet: Quiet };
/** `id`: which of the message's times this is, for good. `setAt`: when the owner last changed it. */
export type MessageTime = { id?: string; n: number; unit: 'day' | 'hour'; at?: string; setAt?: number };
/** Hours the guest's clock is ahead of the resort's; a function when summer time changes it. */
export type Zone = number | ((resortClock: number) => number);

/** Why a message moved or doesn't go. The screens put these in words. */
export type Note =
	| 'after_its_time' | 'too_close' | 'too_late' | 'before_start' | 'other_goes' | 'nothing_to_say'
	| 'booked_late' | 'day_in_both' | 'before_night' | 'after_night';

export type MessageRule<Id extends string = string> = {
	id: Id;
	/** `now`: when it is booked. `if`: only when it changes (`change`) or ends. Else around the start, or the end. */
	kind: 'now' | 'if' | 'before' | 'after';
	change?: boolean;
	anchor?: 'end';
	/** When its time is already over: `soon` goes shortly after the booking, `skip` doesn't go. */
	late?: 'soon' | 'skip';
	/** Its place among the messages about the arrival. Of those that come together only the last goes, and none after a later one went. */
	order?: number;
	night: 'move' | 'send';
	on: boolean;
	times?: MessageTime[];
	/** Why it has nothing to say to this guest; empty when it has. */
	need?: (happening: Happening) => string | null | undefined;
	/** When the owner switched this message on. One that looks back says nothing about what was over by then. */
	since?: number;
};

/** What the messages are about. An appointment within a stay has that stay's arrival and check-out in `from` and `to`. */
export type Happening = {
	booked: number; start: number; end: number; from?: number; to?: number;
	/** The guest is at the resort all along, so only its clock counts. */
	here?: boolean;
	/** `booked` is when it was moved to these times. */
	again?: boolean;
	/** When sending was switched on: nothing from before goes out. */
	since?: number;
	moved?: { at: number; start: number; end: number };
};

/** `planned`: its own time, when it does not go or goes later because that was over when the owner set it. */
export type Send = { due: number | null; planned?: number; last: number; off: number; note?: Note };
export type Row<Id extends string = string> = Send & { key: string; m: MessageRule<Id>; i: number; /** The id of its time; '0' for a message that has none. */ time: string; ev: Happening & { until?: number }; maybe?: true; /** The message that goes instead; its own for a later time of the same one. */ by?: Id; need?: string };

/** Moved reminders go this long before quiet hours, so the backup apps still have time. */
const ROOM = 2 * HOUR;
/** A reminder later than this before the start is no use any more. */
const USEFUL = HOUR;
const STEP = 30 * MIN;
/** How long after its time a message can really go: the engine looks every ten minutes, and many can be due at once. */
export const LAG = 15 * MIN;

const mins = (clock: string) => {
	const [hours, minutes] = clock.split(':').map(Number);
	return hours * 60 + minutes;
};
export const dayStart = (t: number) => Math.floor(t / DAY) * DAY;
const ahead = (tz: Zone, t: number) => typeof tz === 'function' ? tz(t) : tz;

export function isQuiet(t: number, quiet: Quiet) {
	if (!quiet.on) return false;
	const m = (t - dayStart(t)) / MIN, from = mins(quiet.from), to = mins(quiet.to);
	return from > to ? m >= from || m < to : m >= from && m < to;
}

/** The end of the quiet hours `t` falls in. */
function morningAfter(t: number, quiet: Quiet) {
	const end = dayStart(t) + mins(quiet.to) * MIN;
	return end > t ? end : end + DAY;
}

/** Shortly before the quiet hours `t` falls in, but not before that day begins. */
function eveningBefore(t: number, quiet: Quiet) {
	const from = dayStart(t) + mins(quiet.from) * MIN, evening = (from <= t ? from : from - DAY) - ROOM;
	return isQuiet(evening, quiet) ? morningAfter(evening, quiet) : evening;
}

/**
 * Hours to add for the guest's own clock on that date: only before arrival day and after check-out day, and
 * only if that is the rule.
 */
export const awayHours = (date: number, ev: Happening, rules: Pick<TimingRules, 'clock'>, tz: Zone) =>
	rules.clock === 'guest' && !ev.here && (date < dayStart(ev.from ?? ev.start) || date >= dayStart(ev.to ?? ev.end) + DAY) ? ahead(tz, date) : 0;

/** Daytime here, and at home too while the guest is not staying with us: they may still be home, or already in Bangkok. */
export const isDay = (t: number, ev: Happening, rules: TimingRules, tz: Zone) =>
	!isQuiet(t, rules.quiet) && !isQuiet(t + awayHours(t, ev, rules, tz) * HOUR, rules.quiet);

/** The nearest time to `t` that is daytime in both places, best with half an hour left for the next app. Null if there is none within a day. */
function nearestDay(t: number, ev: Happening, rules: TimingRules, tz: Zone, first: number, last: number, backOnly: boolean) {
	for (const room of [STEP, LAG]) for (let k = 0; k <= 48; k++) {
		const back = Math.floor(t / STEP) * STEP - k * STEP, on = Math.ceil(t / STEP) * STEP + k * STEP;
		for (const x of backOnly ? [back] : [back, on]) if (x >= first && x <= last && isDay(x, ev, rules, tz) && isDay(x + room, ev, rules, tz)) return x;
	}
	return null;
}

/** One person's appointments on one resort day are one event, so they get one reminder that lists them all. */
export function groupByDay<T extends { who: string; start: number; end: number }>(list: readonly T[]): (T & { list?: T[] })[] {
	const days = new Map<string, T[]>();
	for (const a of [...list].sort((x, y) => x.start - y.start)) {
		const key = `${a.who}:${dayStart(a.start)}`;
		days.set(key, [...(days.get(key) ?? []), a]);
	}
	return [...days.values()].map(l => l.length === 1 ? l[0] : { ...l[0], end: Math.max(...l.map(a => a.end)), list: l });
}

const baseOf = (m: MessageRule, ev: Happening) => m.anchor === 'end' || m.kind !== 'before' ? ev.end : ev.start;

/** A time as it is set, before anything moves it. */
function setTime(m: MessageRule, t: MessageTime, ev: Happening) {
	const base = baseOf(m, ev), sign = m.kind === 'before' ? -1 : 1;
	return t.unit === 'day' ? dayStart(base) + sign * t.n * DAY + mins(t.at ?? '00:00') * MIN : base + sign * t.n * HOUR;
}

/** When one timed message goes out, or why it doesn't. */
function sendTime(m: MessageRule, t: MessageTime, ev: Happening, rules: TimingRules, tz: Zone = 0): Send {
	const before = m.kind === 'before', local = setTime(m, t, ev);
	// A set day and time belongs to its own date's clock; everything else to the clock of the moment it goes.
	let due = local, off = awayHours(due, ev, rules, tz) * HOUR, note: Note | undefined, planned: number | undefined;
	if (t.unit === 'day') {
		// Asked again at that moment itself, which is on another date than `local` near a summer-time change.
		if (off && typeof tz === 'function') off = tz(local - off) * HOUR;
		due = local - off;
	}
	let first = ev.booked + rules.gap * HOUR;
	const last = before ? baseOf(m, ev) - USEFUL : Infinity;
	const none = (why: Note): Send => ({ due: null, planned: planned ?? due, last, off: 0, note: why });
	if (before && due < first) {
		if (m.late === 'skip') return none(due < ev.booked ? 'after_its_time' : 'too_close');
		due = first;
		off = awayHours(due, ev, rules, tz) * HOUR;
		note = 'booked_late';
	}
	// Over already when the owner set it: it goes from that moment on. Not one set before sending was switched on.
	if (m.late === 'soon' && t.setAt !== undefined && t.setAt > Math.max(due, ev.since ?? 0)) {
		planned = due;
		first = due = t.setAt;
		off = awayHours(due, ev, rules, tz) * HOUR;
		note = undefined;
	}
	if (m.night === 'move' && !(isDay(due, ev, rules, tz) && isDay(due + LAG, ev, rules, tz))) {
		const evening = eveningBefore(due + LAG, rules.quiet);
		// Away from here: the nearest hour that is daytime in both places. A "2 hours before" never moves later.
		const both = off || !isDay(before ? evening : morningAfter(due, rules.quiet), ev, rules, tz) ? nearestDay(due, ev, rules, tz, before ? first : due, last, before && t.unit === 'hour' && due > first) : null;
		if (both !== null) { due = both; note = 'day_in_both'; }
		// No such hour: then by the resort's day alone, never in its night.
		else if (isQuiet(due, rules.quiet) || isQuiet(due + LAG, rules.quiet)) {
			if (before && evening >= first) { due = evening; note = 'before_night'; }
			else { due = morningAfter(due, rules.quiet); note = 'after_night'; }
		}
	}
	if (due > last) return none('too_late');
	// The engine comes some minutes later: that must not be too late.
	return { due, planned, note, last: Math.max(last, due + LAG), off: off / HOUR };
}

/**
 * When a message that is due goes now that its turn has come: at its planned time, unless something held it up.
 * That is a tick that came late, or another message to the same person until `free`. Then at the next time the
 * plan would choose; null when that is too late.
 */
export function goTime(now: number, { due, free, last }: { due: number; free: number; last: number }, ev: Happening, rules: TimingRules, tz: Zone = 0): number | null {
	if (free <= now && due <= now && now - due <= LAG && !isQuiet(now, rules.quiet)) return now;
	const t = Math.max(now, free);
	const good = isDay(t, ev, rules, tz) ? t : nearestDay(t, ev, rules, tz, t, last, false) ?? (isQuiet(t, rules.quiet) ? morningAfter(t, rules.quiet) : t);
	return good > last ? null : good;
}

/** When a message that came due by `now` goes: at its time or, once that is over, at the next one the plan would choose; null when that is too late. */
export const turnTime = (row: { due: number; last: number; ev: Happening }, now: number, rules: TimingRules, tz: Zone = 0): number | null =>
	now - row.due <= LAG ? row.due : goTime(now, { due: row.due, free: 0, last: row.last }, row.ev, rules, tz);

/** Whether a message at `then` takes the place of one at `due`: it goes before it, or too shortly after. */
export const takesPlace = (then: number, due: number, gap: number) => then <= due || then - due < gap * HOUR;

/**
 * Every message for one booking. A moved booking has two parts: what went out for the old dates, then the new
 * dates from the moment it moved. Of the messages about the arrival (`order`) that come together only the last
 * goes; of two times of one message too close together, the later. `maybe`: a message that goes only if
 * something happens.
 */
export function schedule<Id extends string>(msgs: readonly MessageRule<Id>[], ev: Happening, rules: TimingRules, tz: Zone = 0): Row<Id>[] {
	const parts: Row['ev'][] = ev.moved ? [{ ...ev, until: ev.moved.at }, { ...ev, ...ev.moved, booked: ev.moved.at, again: true }] : [ev];
	const rows: Row<Id>[] = [];
	parts.forEach((part, p) => msgs.forEach(m => {
		const add = (i: number, s: Partial<Row<Id>>) => {
			const row: Row<Id> = { key: `${m.id}:${p}:${i}`, m, i, time: m.times?.[i].id ?? '0', ev: part, last: Infinity, off: 0, due: null, ...s }, none = m.need?.(part);
			if (none) Object.assign(row, { planned: row.due ?? row.planned, due: null, note: 'nothing_to_say', need: none });
			// Nothing due before sending started goes, and a thank-you only for what ended after it and after the message was switched on.
			else if (row.due !== null && !row.maybe && (ev.since && row.due < ev.since || m.kind === 'after' && part.end < Math.max(ev.since ?? 0, m.since ?? 0))) Object.assign(row, { planned: row.due, due: null, note: 'before_start' });
			rows.push(row);
		};
		if (m.kind === 'now') { if (!p) add(0, { due: part.booked }); }
		else if (m.kind === 'if') { if (m.change && part.again) add(0, { due: part.booked }); else if (p === parts.length - 1) add(0, { due: part.booked, maybe: true }); }
		else (m.times ?? []).forEach((t, i) => {
			const s = sendTime(m, t, part, rules, tz);
			if (part.until && (s.due === null || s.due >= part.until)) return;
			add(i, s);
		});
	}));
	type Going = Row<Id> & { due: number };
	const own = (r: Row) => setTime(r.m, r.m.times![r.i], r.ev), order = (r: Row) => r.m.order ?? 0, kept: Going[] = [];
	// The last first, so each one left out names one that really goes.
	for (const r of rows.filter((row): row is Going => row.m.on && row.m.times !== undefined && row.due !== null).sort((a, b) => order(b) - order(a) || b.due - a.due || own(b) - own(a))) {
		const later = kept.find((k) => k.ev === r.ev && (k.m === r.m || (order(k) && order(r))) && takesPlace(k.due, r.due, rules.gap));
		if (later) Object.assign(r, { planned: r.planned ?? r.due, due: null, note: 'other_goes', by: later.m.id });
		else kept.unshift(r);
	}
	return rows;
}

/** When a staff message about something that happens at `now` goes; the daily lists have a time of their own. */
export function staffTime(m: { night: 'move' | 'send'; at?: string }, now: number, quiet: Quiet): number {
	if (m.at !== undefined) return dayStart(now) + mins(m.at) * MIN;
	return m.night === 'move' && isQuiet(now, quiet) ? morningAfter(now, quiet) : now;
}

export type Use = 'every' | 'turn' | 'never';
export type Plan<App extends string> = { order: App[]; use: Record<App, Use> };
export type TryState = 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'unsure' | 'skipped';
export type Try<App extends string> = { app: App; at: number; state: TryState; code?: string };

/** The apps tried one by one, with the app the guest booked from moved to the front. */
function turnOrder<App extends string>(plan: Plan<App>, opts: { own?: App; ownFirst: boolean; allowed: Partial<Record<App, boolean>> }): App[] {
	const list = plan.order.filter(app => plan.use[app] === 'turn' && opts.allowed[app]), { own } = opts;
	return opts.ownFirst && own && list.includes(own) ? [own, ...list.filter(app => app !== own)] : list;
}

export type RouteOptions<App extends string> = {
	allowed: Partial<Record<App, boolean>>; own?: App; ownFirst: boolean;
	/** Minutes an app gets to show that a message arrived before the next one repeats it. 0: no other app does. */
	wait: number;
	/** Apps that tell us later whether a message arrived. On the others, sent is all we ever know. */
	tells: (app: App) => boolean;
	quiet: Quiet; night: 'move' | 'send'; tz?: Zone; last?: number;
};
export type Move<App extends string> = { do: 'try'; app: App; at: number } | { do: 'skip'; app: App; code: 'no_time' } | { do: 'wait'; until: number } | { do: 'end' };

/**
 * What one message does next, from what was tried so far. First the apps that always go; then the others
 * one by one, the next only after a failure or the wait time.
 */
export function nextMove<App extends string>(plan: Plan<App>, tries: readonly Try<App>[], opts: RouteOptions<App>, now: number): Move<App> {
	const of = (app: App) => tries.find(x => x.app === app);
	for (const app of plan.order) if (plan.use[app] === 'every' && opts.allowed[app] && !of(app)) return { do: 'try', app, at: now };
	let backup = false;
	for (const app of turnOrder(plan, opts)) {
		const done = of(app);
		if (!done) {
			// The next app waits out the night in both places. Email doesn't: it can be read whenever they wake up.
			const at = backup && opts.night === 'move' && app !== 'email' ? contactAt(now, opts.quiet, opts.tz) : now;
			return at > (opts.last ?? Infinity) ? { do: 'skip', app, code: 'no_time' } : { do: 'try', app, at };
		}
		if (done.state === 'skipped') continue;
		if (done.state === 'sending') return { do: 'wait', until: Infinity };
		if (done.state !== 'failed') {
			const arrived = done.state === 'delivered' || done.state === 'read' || (done.state === 'sent' && !opts.tells(app)), until = done.at + opts.wait * MIN;
			if (arrived || !opts.wait) break;
			if (now < until) return { do: 'wait', until };
		}
		backup = true;
	}
	return tries.some(x => x.state === 'sending') ? { do: 'wait', until: Infinity } : { do: 'end' };
}

/** What came of a message: it reached them, it may have, or no app worked. */
export function outcome<App extends string>(tries: readonly Try<App>[], tells: (app: App) => boolean): 'sent' | 'unsure' | 'failed' {
	if (tries.some(x => x.state === 'delivered' || x.state === 'read' || (x.state === 'sent' && !tells(x.app)))) return 'sent';
	return tries.some(x => x.state === 'sent' || x.state === 'unsure') ? 'unsure' : 'failed';
}

/**
 * The first time from `t` that is daytime here and where the guest is, unless that would be too late: when
 * the next app may try, and when staff should contact a guest no app reached.
 */
export function contactAt(t: number, quiet: Quiet, tz: Zone = 0, last = Infinity) {
	for (let x = t; x <= Math.min(last, t + DAY); x = Math.floor(x / STEP + 1) * STEP) if (!isQuiet(x, quiet) && !isQuiet(x + ahead(tz, x) * HOUR, quiet)) return x;
	// No shared daytime in the next day: the resort's own morning, or right now if even that is too late.
	const morning = isQuiet(t, quiet) ? morningAfter(t, quiet) : t;
	return morning > last ? t : morning;
}
