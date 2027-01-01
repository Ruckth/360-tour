import { v, type Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { getEffectiveSettings } from '../../settings/model';
import { hasContact } from '../../shared/notifications/appointment';
import { resortClock } from '../../shared/notifications/clock';
import { nextMove, type Try } from '../../shared/notifications/rules';
import { appId, MESSAGE_KINDS, TELLS, type App, type MessageId, type NotificationConfig } from '../../shared/notifications/types';
import { canonicalPhone } from '../../shared/phone';
import { appointmentLanguage, appointmentStay, knownFromBooking, knowsItsTime, languageOf, newsOf, waitingConfirmation } from '../model';
import { appointmentPerson } from './appointments';
import { openApp, readConfig } from './engine';
import { linkedApp, stayPerson, type Person } from './people';
import { settingsRow } from './settingsRow';

/**
 * Who hears of a change staff are about to save: which message, on which apps, how soon. Read with the engine's
 * own choice of apps, so what the desk screen says is what goes. Null while sending is off: the screens then
 * say what the app always did.
 */
export const heardValidator = v.union(v.null(), v.object({
	/** The apps it goes to now; a later one may follow when nothing shows that it arrived. */
	apps: v.array(appId),
	/** It waits a few minutes, for more changes of the same day. */
	soon: v.boolean(),
	/** Sending is paused: it waits for someone to send it. */
	held: v.boolean(),
	/** Why nothing goes. `no_news`: nothing changes for the guest. `no_app`: no app can reach them. */
	nothing: v.union(v.null(), v.literal('off'), v.literal('no_news'), v.literal('no_app')),
	/** They never got the booking's confirmation, so this is it, with the new time. */
	confirmation: v.boolean(),
	/** Staff may choose not to tell the guest. */
	canSkip: v.boolean(),
}));
export type Heard = NonNullable<Infer<typeof heardValidator>>;
type Job = Doc<'notificationJobs'>;

const NOTHING: Heard = { apps: [], soon: false, held: false, nothing: 'no_news', confirmation: false, canSkip: false };

/** The apps the first step of this message would ask, as `stepJob` picks them. */
async function firstApps(ctx: QueryCtx, job: Job, person: Person, config: NotificationConfig, now: number): Promise<App[]> {
	const plan = config.messages[job.message as MessageId].plan ?? config.usual.guest, clock = resortClock(now);
	const tries: Try<App>[] = [], apps: App[] = [];
	for (;;) {
		const move = nextMove(plan, tries, {
			allowed: config.allowed, own: person.own, ownFirst: config.ownFirst, wait: config.waitMinutes, tells: (app) => TELLS[app],
			quiet: config.quiet, night: MESSAGE_KINDS[job.message].night,
		}, clock);
		if (move.do !== 'try' || move.at > clock) return apps;
		const { adapter } = await openApp(ctx, move.app, job, person);
		if (adapter) apps.push(move.app);
		tries.push({ app: move.app, at: clock, state: adapter ? 'sent' : 'skipped' });
	}
}

const asJob = (fields: Pick<Job, 'message' | 'subjectType' | 'subjectId' | 'version' | 'locale'>) => ({ ...fields, audience: 'guest' as const, tries: [] }) as unknown as Job;

/** `contact`: what staff have typed and not saved yet. */
export async function stayHears(ctx: QueryCtx, stay: Doc<'bookings'>, message: 'confirmed' | 'changed' | 'cancelled' | 'receipt', contact: { email?: string; phone?: string } = {}, now = Date.now()) {
	const row = await settingsRow(ctx);
	// Entered without telling the guest: the switch then sends the email of before, as `notifyStay` leaves it to.
	if (!row?.on || stay.guestEmailsOff) return null;
	const config = await readConfig(ctx, row, await getEffectiveSettings(ctx));
	// Booked a moment ago, and they haven't heard of it: the confirmation has the change in it, and doesn't go when it is cancelled.
	const first = message !== 'confirmed' && message !== 'receipt' && await waitingConfirmation(ctx, stay._id, now) !== undefined;
	if (first && message === 'cancelled') return NOTHING;
	if (!config.messages[first ? 'confirmed' : message].on) return { ...NOTHING, nothing: 'off' as const };
	const saved = stayPerson(stay), typed = contact.phone === undefined ? saved.phone : contact.phone.trim() || undefined;
	const person = { ...saved, email: contact.email === undefined ? saved.email : contact.email.trim() || undefined, phone: typed, own: await linkedApp(ctx, stay) ?? saved.own };
	const job = asJob({ message: first ? 'confirmed' : message, subjectType: 'stay', subjectId: stay._id, version: String(stay.revision ?? 0), locale: languageOf(config.language, stay) });
	// A WhatsApp yes is for one number.
	const newNumber = canonicalPhone(typed ?? '') !== canonicalPhone(saved.phone ?? '');
	const apps = await firstApps(ctx, job, person, newNumber ? { ...config, allowed: { ...config.allowed, whatsapp: false } } : config, now);
	return { apps, soon: first, held: row.paused !== undefined, nothing: apps.length ? null : 'no_app' as const, confirmation: first, canSkip: !first };
}

/** `start`: the time it is moved to; left out, it is cancelled. `staffId`: who it is then with. */
export async function visitHears(ctx: QueryCtx, appointment: Doc<'appointments'>, start: number | null, staffId = appointment.staffId, now = Date.now()): Promise<Heard | null> {
	const row = await settingsRow(ctx);
	if (!row?.on) return null;
	const staff = staffId === appointment.staffId ? null : await ctx.db.get(staffId);
	const after = start === null ? { ...appointment, status: 'cancelled' as const }
		: { ...appointment, start, end: start + (appointment.end - appointment.start), ...(staff ? { staffId, staffNameSnapshot: staff.name } : {}) };
	if (start === appointment.start && !staff) return NOTHING;
	const knew = await knownFromBooking(ctx, row, appointment, now), { news, refusal } = await newsOf(ctx, after, now, { knew });
	if (!news || refusal || !hasContact(after)) return NOTHING;
	const config = await readConfig(ctx, row, await getEffectiveSettings(ctx));
	if (!config.messages[news.message].on) return { ...NOTHING, nothing: 'off' };
	const stay = await appointmentStay(ctx, after), person = await appointmentPerson(ctx, after, stay);
	const locale = config.language === 'guest' ? await appointmentLanguage(ctx, after, stay) : 'en' as const;
	// Only somebody else does it: WhatsApp's approved text names no therapist, so it isn't asked.
	const therapistOnly = news.message === 'moved' && start === appointment.start;
	const asked = therapistOnly ? { ...config, allowed: { ...config.allowed, whatsapp: false } } : config;
	const apps = await firstApps(ctx, asJob({ message: news.message, subjectType: 'appointment', subjectId: after._id, version: String(news.start), locale }), person, asked, now);
	const canSkip = news.message === 'dropped' || news.message === 'moved' && await knowsItsTime(ctx, row, appointment, now);
	return { apps, soon: true, held: row.paused !== undefined, nothing: apps.length ? null : 'no_app', confirmation: news.message === 'booked', canSkip };
}
