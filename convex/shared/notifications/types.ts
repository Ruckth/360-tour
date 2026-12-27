import { v, type Infer } from 'convex/values';
import { BOOKING_RULE_DEFAULTS } from '../siteSettings';
import { isQuiet, type MessageRule, type MessageTime, type Plan, type TimingRules } from './rules';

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

/** Optional fields on `bookings` and `appointments`. `guestTimeZone` is an IANA name that `zones.ts` knows. */
export const notificationBookingFields = {
	guestTimeZone: v.optional(v.string()),
	whatsappUpdates: v.optional(whatsappUpdates),
	whatsappRefused: v.optional(whatsappRefused),
};

// ---------------------------------------------------------------------------------------------
// Messages, apps and the owner's settings.

export const APPS = ['whatsapp', 'email', 'line'] as const;
export type App = (typeof APPS)[number];
/** Which apps tell us later whether a message arrived. On the others, sent is all we ever know, until it comes back. */
export const TELLS: Record<App, boolean> = { whatsapp: true, email: false, line: false };

export const STAY_MESSAGES = ['confirmed', 'pay', 'trip', 'before', 'arrive', 'leave', 'after', 'changed', 'cancelled'] as const;
export const APPOINTMENT_MESSAGES = ['booked', 'remind', 'thanks', 'moved', 'dropped'] as const;
export const STAFF_MESSAGES = ['newb', 'help', 'smoved', 'tomorrow'] as const;
export const MESSAGES = [...STAY_MESSAGES, ...APPOINTMENT_MESSAGES, ...STAFF_MESSAGES] as const;
export type StayMessage = (typeof STAY_MESSAGES)[number];
export type MessageId = (typeof MESSAGES)[number];
/** What happens to a booking or appointment right now, rather than at a set time before or after it. */
export type StayEvent = Extract<StayMessage, 'confirmed' | 'changed' | 'cancelled'>;
export type AppointmentMessage = (typeof APPOINTMENT_MESSAGES)[number];
export type AppointmentEvent = Extract<AppointmentMessage, 'booked' | 'moved' | 'dropped'>;

export const appId = v.union(v.literal('whatsapp'), v.literal('email'), v.literal('line'));
export const messageId = v.union(
	v.literal('confirmed'), v.literal('pay'), v.literal('trip'), v.literal('before'), v.literal('arrive'), v.literal('leave'), v.literal('after'), v.literal('changed'), v.literal('cancelled'),
	v.literal('booked'), v.literal('remind'), v.literal('thanks'), v.literal('moved'), v.literal('dropped'),
	v.literal('newb'), v.literal('help'), v.literal('smoved'), v.literal('tomorrow'),
);

const use = v.union(v.literal('every'), v.literal('turn'), v.literal('never'));
const plan = v.object({ order: v.array(appId), use: v.object({ whatsapp: use, email: use, line: use }) });
const messageTime = v.object({ n: v.number(), unit: v.union(v.literal('day'), v.literal('hour')), at: v.optional(v.string()) });
const messageSetting = v.object({
	on: v.boolean(),
	/** Days or hours before or after; only for messages that have a time. */
	times: v.optional(v.array(messageTime)),
	/** This message's own apps, instead of the usual ones. */
	plan: v.optional(plan),
	/** Staff messages: who gets it. */
	people: v.optional(v.array(v.string())),
});

/** What the owner can set. */
export const notificationConfig = v.object({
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
		confirmed: v.optional(messageSetting), pay: v.optional(messageSetting), trip: v.optional(messageSetting), before: v.optional(messageSetting), arrive: v.optional(messageSetting),
		leave: v.optional(messageSetting), after: v.optional(messageSetting), changed: v.optional(messageSetting), cancelled: v.optional(messageSetting),
		booked: v.optional(messageSetting), remind: v.optional(messageSetting), thanks: v.optional(messageSetting), moved: v.optional(messageSetting), dropped: v.optional(messageSetting),
		newb: v.optional(messageSetting), help: v.optional(messageSetting), smoved: v.optional(messageSetting), tomorrow: v.optional(messageSetting),
	}),
});
/** As stored: a message added in a later version is missing until the owner saves again. */
type SavedConfig = Infer<typeof notificationConfig>;
export type MessageSetting = Infer<typeof messageSetting>;
export type NotificationConfig = SavedConfig & { messages: Record<MessageId, MessageSetting> };

/** What a message is, which the owner can't change. `call`: staff contact the guest when no app works. */
type MessageKind = Pick<MessageRule, 'kind' | 'change' | 'anchor' | 'late' | 'night'> & { audience: 'guest' | 'staff'; call: boolean };
export const MESSAGE_KINDS: Record<MessageId, MessageKind> = {
	confirmed: { kind: 'now', night: 'send', audience: 'guest', call: true },
	pay: { kind: 'before', late: 'skip', night: 'move', audience: 'guest', call: true },
	trip: { kind: 'before', late: 'soon', night: 'move', audience: 'guest', call: true },
	before: { kind: 'before', late: 'soon', night: 'move', audience: 'guest', call: true },
	arrive: { kind: 'before', late: 'soon', night: 'move', audience: 'guest', call: false },
	leave: { kind: 'before', anchor: 'end', late: 'skip', night: 'move', audience: 'guest', call: false },
	after: { kind: 'after', night: 'move', audience: 'guest', call: false },
	changed: { kind: 'if', change: true, night: 'send', audience: 'guest', call: true },
	cancelled: { kind: 'if', night: 'send', audience: 'guest', call: true },
	booked: { kind: 'now', night: 'send', audience: 'guest', call: false },
	remind: { kind: 'before', late: 'skip', night: 'move', audience: 'guest', call: true },
	thanks: { kind: 'after', night: 'move', audience: 'guest', call: false },
	moved: { kind: 'if', change: true, night: 'send', audience: 'guest', call: true },
	dropped: { kind: 'if', night: 'send', audience: 'guest', call: true },
	newb: { kind: 'now', night: 'move', audience: 'staff', call: false },
	help: { kind: 'now', night: 'send', audience: 'staff', call: true },
	smoved: { kind: 'now', night: 'move', audience: 'staff', call: true },
	tomorrow: { kind: 'now', night: 'move', audience: 'staff', call: false },
};

const days = (n: number, at: string): MessageTime => ({ n, unit: 'day', at });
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
			trip: { on: true, times: [days(7, '09:00')] },
			before: { on: true, times: [days(today.preArrivalDaysBefore, '09:00')] },
			arrive: { on: true, times: [days(0, '09:00')], plan: withEmail() },
			leave: { on: true, times: [days(1, '18:00')] },
			after: { on: true, times: [days(today.reviewDaysAfter === BOOKING_RULE_DEFAULTS.reviewDaysAfter ? 2 : today.reviewDaysAfter, '10:00')] },
			changed: { on: true },
			cancelled: { on: true, plan: withEmail() },
			booked: { on: true },
			remind: { on: true, times: [days(1, '10:00'), { n: 2, unit: 'hour' }] },
			thanks: { on: false, times: [days(1, '10:00')] },
			moved: { on: true },
			dropped: { on: true },
			newb: { on: false }, help: { on: false }, smoved: { on: false }, tomorrow: { on: false, times: [days(0, '18:00')] },
		},
	};
}

/** The settings in force: what the owner saved over the defaults. */
export function configFrom(saved: SavedConfig | undefined, today: { preArrivalDaysBefore: number; reviewDaysAfter: number }): NotificationConfig {
	const defaults = defaultConfig(today);
	return saved ? { ...saved, messages: { ...defaults.messages, ...saved.messages } } : defaults;
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const whole = (n: number, from: number, to: number) => Number.isInteger(n) && n >= from && n <= to;
/** The furthest ahead or behind a time may be set: how far the engine looks for bookings. */
export const MAX_DAYS = 30;

/** What is wrong with settings someone wants to save, in words for them; null when nothing is. */
export function configProblem(config: SavedConfig): string | null {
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

/** These messages as the timing rules read them. */
export const messageRules = <Id extends MessageId>(config: NotificationConfig, ids: readonly Id[]): MessageRule<Id>[] =>
	ids.map((id) => ({ id, ...MESSAGE_KINDS[id], on: config.messages[id].on, times: config.messages[id].times }));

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
