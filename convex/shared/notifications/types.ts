import { v, type Infer } from 'convex/values';
import { messageLanguage } from '../guestProfileOptions';
import { BOOKING_RULE_DEFAULTS } from '../siteSettings';
import { RESORT_OFFSET_MS } from '../time';
import { isQuiet, type MessageRule, type Plan, type TimingRules } from './rules';

// ---------------------------------------------------------------------------------------------
// What a booking or appointment keeps about the guest, so later messages reach them.

/** The wording a guest ticked. A new wording gets a new id. */
export const WHATSAPP_WORDING_VERSION = 'whatsapp-updates-v2';

/** A yes to booking updates on WhatsApp: when, to which wording, and by whom (`guest` or the staff email). Not a marketing consent. */
export const whatsappUpdates = v.object({ at: v.number(), wording: v.string(), by: v.string() });
export type WhatsappUpdates = Infer<typeof whatsappUpdates>;
/** Staff took the yes away: when, and who. Kept on the record it was taken from, so a yes on the stay doesn't bring it back for one appointment. A later yes on that record replaces it. */
const whatsappRefused = v.object({ at: v.number(), by: v.string() });
export type WhatsappRefused = Infer<typeof whatsappRefused>;

/**
 * Optional fields on `bookings` and `appointments`. `guestTimeZone` is an IANA name that `zones.ts` knows.
 * `noticedLocale` is a language we noticed (chat, proposal page) and nobody chose: only the new messages
 * read it (`messageLocale`), never today's emails or pay pages, which read `guestLocale`.
 */
export const notificationBookingFields = {
	guestTimeZone: v.optional(v.string()),
	whatsappUpdates: v.optional(whatsappUpdates),
	whatsappRefused: v.optional(whatsappRefused),
	noticedLocale: v.optional(messageLanguage),
};

// ---------------------------------------------------------------------------------------------
// Messages, apps and the owner's settings.

export const APPS = ['whatsapp', 'email', 'line'] as const;
export type App = (typeof APPS)[number];
/** Which apps tell us later whether a message arrived. On the others, sent is all we ever know, until it comes back. */
export const TELLS: Record<App, boolean> = { whatsapp: true, email: false, line: false };

export const STAY_MESSAGES = ['confirmed', 'pay', 'trip', 'before', 'arrive', 'leave', 'after', 'changed', 'cancelled', 'receipt'] as const;
export const APPOINTMENT_MESSAGES = ['booked', 'remind', 'thanks', 'moved', 'dropped'] as const;
export const STAFF_MESSAGES = ['newb', 'help', 'transfer', 'approval', 'smoved', 'tomorrow', 'monthend'] as const;
/** Goes only when somebody asks for it where it happens (the box beside Mark paid), so the settings list has no row for it. */
const ASKED_MESSAGES = ['paysent'] as const;
export const MESSAGES = [...STAY_MESSAGES, ...APPOINTMENT_MESSAGES, ...STAFF_MESSAGES, ...ASKED_MESSAGES] as const;
export type StayMessage = (typeof STAY_MESSAGES)[number];
export type MessageId = (typeof MESSAGES)[number];
/** What happens to a booking or appointment right now, rather than at a set time before or after it. */
export type StayEvent = Extract<StayMessage, 'confirmed' | 'changed' | 'cancelled'>;
export type AppointmentMessage = (typeof APPOINTMENT_MESSAGES)[number];
export type AppointmentEvent = Extract<AppointmentMessage, 'booked' | 'moved' | 'dropped'>;

export const appId = v.union(v.literal('whatsapp'), v.literal('email'), v.literal('line'));
export const messageId = v.union(
	v.literal('confirmed'), v.literal('pay'), v.literal('trip'), v.literal('before'), v.literal('arrive'), v.literal('leave'), v.literal('after'), v.literal('changed'), v.literal('cancelled'), v.literal('receipt'),
	v.literal('booked'), v.literal('remind'), v.literal('thanks'), v.literal('moved'), v.literal('dropped'),
	v.literal('newb'), v.literal('help'), v.literal('transfer'), v.literal('approval'), v.literal('smoved'), v.literal('tomorrow'), v.literal('monthend'), v.literal('paysent'),
);

const use = v.union(v.literal('every'), v.literal('turn'), v.literal('never'));
const plan = v.object({ order: v.array(appId), use: v.object({ whatsapp: use, email: use, line: use }) });
/** `setAt`: when the owner last changed this time; the server notes it, whatever a screen sends. None: it is as it was from the start. */
const timeFields = { n: v.number(), unit: v.union(v.literal('day'), v.literal('hour')), at: v.optional(v.string()), setAt: v.optional(v.number()) };
/**
 * `id` is this time's own for good, also when it is edited or moves in the list: what already went out at it is
 * known by it. The server gives it (`withTimeIds`) and never uses it for another time.
 */
const savedTime = v.object({ id: v.string(), ...timeFields });
/** From a screen: a new time has no id yet. */
const sentTime = v.object({ id: v.optional(v.string()), ...timeFields });

const settingOf = <Time extends typeof savedTime | typeof sentTime>(time: Time) => v.object({
	on: v.boolean(),
	/** When the owner last switched it on; the server notes it, whatever a screen sends. None: it is as it was from the start. */
	onAt: v.optional(v.number()),
	/** Days or hours before or after; only for messages that have a time. */
	times: v.optional(v.array(time)),
	/** This message's own apps, instead of the usual ones. */
	plan: v.optional(plan),
	/** Staff messages: who gets it. */
	people: v.optional(v.array(v.string())),
});

function configOf<Time extends typeof savedTime | typeof sentTime>(time: Time) {
	const setting = v.optional(settingOf(time));
	return v.object({
		/** Whose clock a set time is on while the guest isn't at the resort. */
		clock: v.union(v.literal('guest'), v.literal('resort')),
		language: v.union(v.literal('guest'), v.literal('en')),
		/** Hours between two messages to one person. */
		gapHours: v.number(),
		/** Minutes an app gets to show a message arrived before the next one repeats it; 0: it never does. */
		waitMinutes: v.number(),
		quiet: v.object({ on: v.boolean(), from: v.string(), to: v.string() }),
		/** Start with the app the guest booked from. */
		ownFirst: v.boolean(),
		allowed: v.object({ whatsapp: v.boolean(), email: v.boolean(), line: v.boolean() }),
		usual: v.object({ guest: plan, staff: plan }),
		messages: v.object({
			confirmed: setting, pay: setting, trip: setting, before: setting, arrive: setting, leave: setting, after: setting, changed: setting, cancelled: setting, receipt: setting,
			booked: setting, remind: setting, thanks: setting, moved: setting, dropped: setting, newb: setting, help: setting, transfer: setting, approval: setting, smoved: setting, tomorrow: setting, monthend: setting, paysent: setting,
		}),
	});
}

/** What the owner can set, as stored. */
export const notificationConfig = configOf(savedTime);
/** The same, as a screen sends it. */
export const sentNotificationConfig = configOf(sentTime);
/** As stored: a message added in a later version is missing until the owner saves again. */
type SavedConfig = Infer<typeof notificationConfig>;
type SentConfig = Infer<typeof sentNotificationConfig>;
export type MessageSetting = NonNullable<SavedConfig['messages'][MessageId]>;
export type SentMessageSetting = NonNullable<SentConfig['messages'][MessageId]>;
export type NotificationConfig = SavedConfig & { messages: Record<MessageId, MessageSetting> };

/** What a message is, which the owner can't change. `call`: staff contact the guest when no app works. */
type MessageKind = Pick<MessageRule, 'kind' | 'change' | 'anchor' | 'late' | 'order' | 'night'> & { audience: 'guest' | 'staff'; call: boolean };
export const MESSAGE_KINDS: Record<MessageId, MessageKind> = {
	confirmed: { kind: 'now', night: 'send', audience: 'guest', call: true },
	pay: { kind: 'before', late: 'skip', night: 'move', audience: 'guest', call: true },
	trip: { kind: 'before', late: 'soon', order: 1, night: 'move', audience: 'guest', call: true },
	before: { kind: 'before', late: 'soon', order: 2, night: 'move', audience: 'guest', call: true },
	arrive: { kind: 'before', late: 'soon', order: 3, night: 'move', audience: 'guest', call: false },
	leave: { kind: 'before', anchor: 'end', late: 'skip', night: 'move', audience: 'guest', call: false },
	after: { kind: 'after', night: 'move', audience: 'guest', call: false },
	changed: { kind: 'if', change: true, night: 'send', audience: 'guest', call: true },
	cancelled: { kind: 'if', night: 'send', audience: 'guest', call: true },
	receipt: { kind: 'if', night: 'send', audience: 'guest', call: false },
	booked: { kind: 'now', night: 'send', audience: 'guest', call: false },
	remind: { kind: 'before', late: 'skip', night: 'move', audience: 'guest', call: true },
	thanks: { kind: 'after', night: 'move', audience: 'guest', call: false },
	moved: { kind: 'if', change: true, night: 'send', audience: 'guest', call: true },
	dropped: { kind: 'if', night: 'send', audience: 'guest', call: true },
	newb: { kind: 'now', night: 'move', audience: 'staff', call: false },
	help: { kind: 'now', night: 'send', audience: 'staff', call: true },
	transfer: { kind: 'now', night: 'move', audience: 'staff', call: false },
	approval: { kind: 'now', night: 'send', audience: 'staff', call: false },
	smoved: { kind: 'now', night: 'move', audience: 'staff', call: true },
	tomorrow: { kind: 'now', night: 'move', audience: 'staff', call: false },
	monthend: { kind: 'now', night: 'move', audience: 'staff', call: false },
	paysent: { kind: 'now', night: 'move', audience: 'staff', call: false },
};

const days = (n: number, at: string) => ({ id: 'first', n, unit: 'day' as const, at });
/** Email goes every time, for what a guest must have in writing or may read on a plane; the other apps as usual. */
const withEmail = (): Plan<App> => ({ order: ['email', 'whatsapp', 'line'], use: { email: 'every', whatsapp: 'turn', line: 'turn' } });

/** The settings before the owner changes anything. Two follow what is already saved for today's emails. */
function defaultConfig(today: { preArrivalDaysBefore: number; reviewDaysAfter: number }): NotificationConfig {
	return {
		clock: 'guest', language: 'guest', gapHours: 2, waitMinutes: 30, quiet: { on: true, from: '21:00', to: '08:00' }, ownFirst: true,
		allowed: { whatsapp: false, email: true, line: false },
		usual: {
			guest: { order: ['whatsapp', 'email', 'line'], use: { whatsapp: 'turn', email: 'turn', line: 'turn' } },
			staff: { order: ['line', 'email', 'whatsapp'], use: { line: 'turn', email: 'turn', whatsapp: 'never' } },
		},
		messages: {
			confirmed: { on: true, plan: withEmail() },
			pay: { on: false, times: [days(7, '10:00')] },
			// Off until the owner wants it: three days ahead the same question goes out, with the arrival card.
			trip: { on: false, times: [days(7, '09:00')] },
			before: { on: true, times: [days(today.preArrivalDaysBefore, '09:00')] },
			arrive: { on: true, times: [days(0, '09:00')], plan: withEmail() },
			leave: { on: true, times: [days(1, '18:00')] },
			after: { on: true, times: [days(today.reviewDaysAfter === BOOKING_RULE_DEFAULTS.reviewDaysAfter ? 2 : today.reviewDaysAfter, '10:00')] },
			changed: { on: true },
			cancelled: { on: true, plan: withEmail() },
			receipt: { on: false, plan: withEmail() },
			booked: { on: true },
			remind: { on: true, times: [days(1, '10:00'), { id: 'second', n: 2, unit: 'hour' }] },
			thanks: { on: false, times: [days(1, '10:00')] },
			moved: { on: true },
			dropped: { on: true },
			newb: { on: false }, help: { on: false }, transfer: { on: false }, approval: { on: false }, smoved: { on: false }, tomorrow: { on: false, times: [days(0, '18:00')] }, monthend: { on: false },
			// The box on Pay › Month decides each time.
			paysent: { on: true },
		},
	};
}

/** The settings in force: what the owner saved over the defaults. */
export function configFrom(saved: SavedConfig | undefined, today: { preArrivalDaysBefore: number; reviewDaysAfter: number }): NotificationConfig {
	const defaults = defaultConfig(today);
	return saved ? { ...saved, messages: { ...defaults.messages, ...saved.messages } } : defaults;
}

type Time = NonNullable<MessageSetting['times']>[number];
type SentTime = NonNullable<SentMessageSetting['times']>[number];
const sameTime = (old: Time, { n, unit, at }: SentTime) => old.n === n && old.unit === unit && old.at === at;

/**
 * Each time with its id: its own when these settings already have it on this message; from a screen that sends
 * none, the id of the same time, else of one that is gone from the list. One that changed or is new was set `now`.
 */
function idsOf(times: SentTime[], saved: Time[] = [], fresh: () => string, now: number): Time[] {
	const left = [...saved], olds: (Time | undefined)[] = times.map(() => undefined);
	const give = (match: (old: Time, time: SentTime) => boolean) => times.forEach((time, i) => {
		const found = olds[i] === undefined ? left.findIndex((old) => match(old, time)) : -1;
		if (found >= 0) olds[i] = left.splice(found, 1)[0];
	});
	give((old, { id }) => old.id === id);
	give((old, time) => time.id === undefined && sameTime(old, time));
	give((_old, { id }) => id === undefined);
	return times.map((time, i) => {
		const old = olds[i];
		return { ...time, id: old?.id ?? fresh(), setAt: old && sameTime(old, time) ? old.setAt : now };
	});
}

/** Settings someone saves `now`, with the ids of their times: a new one from `fresh`. A message left out stays as it is. */
export function withTimeIds(sent: SentConfig, saved: NotificationConfig, fresh: () => string, now: number): NotificationConfig {
	const messages = Object.fromEntries(MESSAGES.map((id) => {
		const { times, ...setting } = sent.messages[id] ?? saved.messages[id], was = saved.messages[id];
		const onAt = setting.on && !was.on ? now : was.onAt;
		delete setting.onAt;
		return [id, { ...setting, ...(onAt === undefined ? {} : { onAt }), ...(times ? { times: idsOf(times, was.times, fresh, now) } : {}) }];
	})) as NotificationConfig['messages'];
	return { ...sent, messages };
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const whole = (n: number, from: number, to: number) => Number.isInteger(n) && n >= from && n <= to;
/** The furthest ahead or behind a time may be set: how far the engine looks for bookings. */
export const MAX_DAYS = 30;

/** What is wrong with settings someone wants to save, in words for them; null when nothing is. */
export function configProblem(config: SentConfig): string | null {
	if (!whole(config.gapHours, 0, 12)) return 'Choose 0 to 12 hours between two messages.';
	if (!whole(config.waitMinutes, 0, 24 * 60)) return 'Choose a wait of up to 24 hours before the next app.';
	if (!CLOCK.test(config.quiet.from) || !CLOCK.test(config.quiet.to) || config.quiet.from === config.quiet.to) return 'Set when the quiet hours start and end.';
	for (const id of MESSAGES) {
		const message = config.messages[id], { kind } = MESSAGE_KINDS[id];
		if (!message) continue;
		const timed = kind === 'before' || kind === 'after' || id === 'tomorrow';
		if (timed ? !message.times || !whole(message.times.length, 1, 3) : message.times !== undefined) return timed ? 'Give each message 1 to 3 times.' : 'This message goes right away, so it has no time.';
		for (const { n, unit, at } of message.times ?? []) {
			if (unit === 'day' ? !whole(n, kind === 'after' ? 1 : 0, MAX_DAYS) : !whole(n, 1, 72)) return `Choose ${kind === 'after' ? 1 : 0} to ${MAX_DAYS} days, or 1 to 72 hours.`;
			if (unit === 'day' ? at === undefined || !CLOCK.test(at) : at !== undefined) return 'Set a time of day for each day.';
		}
		const times = (message.times ?? []).map(({ n, unit, at }) => `${n} ${unit} ${at}`);
		if (new Set(times).size < times.length) return 'Two times of a message are the same. Change or remove one.';
		if ((message.people?.length ?? 0) > 100) return 'Choose at most 100 people.';
		if (id === 'tomorrow') {
			const [first, ...more] = message.times ?? [];
			if (more.length) return '“Your work tomorrow” has one time.';
			// It is never sent at night, and by morning tomorrow is today.
			if (message.on && first?.at && isQuiet(Date.parse(`1970-01-01T${first.at}:00Z`), config.quiet)) return 'Choose a time outside the quiet hours for “Your work tomorrow”.';
		}
	}
	for (const { order } of [config.usual.guest, config.usual.staff, ...MESSAGES.flatMap((id) => config.messages[id]?.plan ?? [])]) {
		if (order.length !== APPS.length || !APPS.every((app) => order.includes(app))) return 'Put every app in the order once.';
	}
	return null;
}

/** These messages as the timing rules read them, on the resort's clock. */
export const messageRules = <Id extends MessageId>(config: NotificationConfig, ids: readonly Id[]): MessageRule<Id>[] => ids.map((id) => ({
	id, ...MESSAGE_KINDS[id], on: config.messages[id].on,
	since: config.messages[id].onAt === undefined ? undefined : config.messages[id].onAt + RESORT_OFFSET_MS,
	times: config.messages[id].times?.map((time) => ({ ...time, setAt: time.setAt === undefined ? undefined : time.setAt + RESORT_OFFSET_MS })),
}));

export const timingRules = (config: NotificationConfig): TimingRules => ({ clock: config.clock, gap: config.gapHours, quiet: config.quiet });

// ---------------------------------------------------------------------------------------------
// Jobs: one per message, subject and date.

/** On a guest's WhatsApp line: which message of ours it came after, sent when, about what, and whether that asked for their flight. The words of neither. */
export const messageAbout = v.object({
	message: messageId, at: v.number(), subjectType: v.union(v.literal('stay'), v.literal('appointment')), subjectId: v.string(), asked: v.optional(v.literal('flight')),
});
export type MessageAbout = Infer<typeof messageAbout>;

export const jobState = v.union(
	v.literal('due'), v.literal('trying'), v.literal('sent'), v.literal('unsure'), v.literal('failed'), v.literal('skipped'), v.literal('held'),
);
export const jobTry = v.object({
	app: appId, at: v.number(), code: v.optional(v.string()),
	state: v.union(v.literal('sending'), v.literal('sent'), v.literal('delivered'), v.literal('read'), v.literal('failed'), v.literal('unsure'), v.literal('skipped')),
});
export type SubjectType = 'stay' | 'appointment' | 'day';
