import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { confirmTripLink, emailStayEvent, guestSiteBase, issueTripLink, markLifecycleEmail, tripLinkUrl, withdrawTripLink } from '../../bookings/model';
import { maintenancePaused } from '../../lib/maintenance';
import { getEffectiveSettings } from '../../settings/model';
import { fromResortClock, resortClock, zoneAhead } from '../../shared/notifications/clock';
import { awayHours, contactAt, goTime, HOUR, LAG, nextMove, outcome, type Happening, type Move, type Zone } from '../../shared/notifications/rules';
import { configFrom, MESSAGE_KINDS, timingRules, type App, type NotificationConfig, type StayEvent, type StayMessage } from '../../shared/notifications/types';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { DAY_MS } from '../../shared/time';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import { counts, jobRefusal, jobStay, languageOf, scheduleStep, settingsRow, subjectJobs, TRY_LIMIT_MS, wasTried } from '../model';
import { ADAPTERS } from './apps';
import { writeEmail } from './apps/email';
import { stayContent, type Content } from './content';
import { stayPerson, type Person } from './people';
import { stayHappening, stayRows, staySubject, type StaySubject } from './subjects';

/**
 * One message, step by step: whether it may still go, when, and on which app. A step runs when a job is made,
 * when a try ends and when a wait is over; each reads everything anew, so running one twice changes nothing.
 */
type Job = Doc<'notificationJobs'>;
type Tries = Job['tries'];

const tells = (app: App) => ADAPTERS[app]?.tells ?? false;
/** How long a message no app delivered stays on the list for staff when it has no end of its own. */
const LISTED_MS = 7 * DAY_MS;
/** Messages to the same person looked at for the hours between two. */
const TALKS = 50;

/** The owner's settings in force; those before the owner saved any when there is no row. */
export async function readConfig(ctx: QueryCtx, row: Doc<'notificationSettings'> | null, site?: EffectiveSettings): Promise<NotificationConfig> {
	return configFrom(row?.config, (site ?? await getEffectiveSettings(ctx)).bookingRules);
}

/** The job, with an end for each try that waited too long: no answer is coming, and it may have gone out, so not on this app again. */
export const withAnswers = (job: Job, now: number): Job =>
	({ ...job, tries: job.tries.map((item) => item.state === 'sending' && now - item.at >= TRY_LIMIT_MS ? { ...item, state: 'unsure' as const, code: 'no_answer' } : item) });

/** Ends a job. Its My trip link goes with it: the guest's older one stops only when this one reached them. */
export async function endJob(ctx: MutationCtx, job: Job, end: Pick<Job, 'state'> & Partial<Pick<Job, 'reason' | 'tries' | 'contactAt'>>, now: number) {
	if (job.tripGrantId) {
		if (end.state === 'sent') await confirmTripLink(ctx, job.tripGrantId, now);
		else if (end.state !== 'unsure') await withdrawTripLink(ctx, job.tripGrantId);
	}
	// On the list while it is of use, and for a day at least, so that someone sees it.
	const listed = end.state === 'failed' ? Math.max(job.last ?? now + LISTED_MS, (end.contactAt ?? now) + DAY_MS) : now;
	await ctx.db.patch(job._id, { reason: undefined, contactAt: undefined, restarts: undefined, ...end, nextAt: listed, tripLink: undefined, ...(end.state === 'sent' || end.state === 'unsure' ? {} : { tripGrantId: undefined }) });
}

/**
 * Ends a message that must not go (any more), or says what became of it when it went already. When the owner
 * stopped sending, the guest still hears what happened to their booking, by today's email.
 */
export async function stopJob(ctx: MutationCtx, job: Job, reason: string, now: number) {
	// The answer of a try on its way still comes, or the time for it runs out: it ends then. One that already waits
	// for that is left alone, so that Stop, which goes through them all page by page, meets each only once.
	if (job.tries.some((item) => item.state === 'sending')) {
		if (job.nextAt <= now) await ctx.db.patch(job._id, { nextAt: now + TRY_LIMIT_MS, restarts: undefined });
		return;
	}
	const came = outcome(job.tries, tells), untold = came === 'failed' && reason === 'stopped' && !job.tries.some((item) => counts(item) && item.state === 'failed');
	if (untold && isEvent(job.message) && !await jobRefusal(ctx, job, now)) await emailStayEvent(ctx, (await jobStay(ctx, job))!._id, job.message);
	if (came !== 'failed') return await endJob(ctx, job, { state: came, tries: job.tries }, now);
	// It was due, and the guest never heard of it: someone has to tell them.
	const contact = reason === 'too_late' && await asksStaff(ctx, job) ? await contactTime(ctx, job, now) : null;
	await endJob(ctx, job, { ...(contact === null ? { state: 'skipped' } : { state: 'failed', contactAt: contact }), reason, tries: job.tries }, now);
}
/** Whether staff contact the guest when no app works: for the arrival message only when it went in place of "coming up", which asks for that. */
async function asksStaff(ctx: QueryCtx, job: Job): Promise<boolean> {
	if (job.message !== 'arrive') return MESSAGE_KINDS[job.message].call;
	return !(await subjectJobs(ctx, 'stay', job.subjectId)).some((other) => other.message === 'before' && other.version === job.version && (other.state === 'failed' || wasTried(other)));
}
/** The guest's own clock while they are not here with us: for the next app, and for staff who call. */
function awayZone(clock: number, happening: Happening, person: Person): Zone {
	const zone = zoneAhead(person.zone);
	return awayHours(clock, happening, { clock: 'guest' }, zone) ? zone : 0;
}
/** When staff should contact the guest of a message that is over its time: the next daytime for both; null when nothing says how. */
async function contactTime(ctx: QueryCtx, job: Job, now: number): Promise<number | null> {
	const stay = await jobStay(ctx, job), person = stay && stayPerson(stay);
	if (!person?.phone && !person?.email) return null;
	const { quiet } = await readConfig(ctx, await settingsRow(ctx)), clock = resortClock(now);
	return fromResortClock(contactAt(clock, quiet, awayZone(clock, await stayHappening(ctx, stay!), person)));
}
const isEvent = (message: Job['message']): message is StayEvent => message === 'confirmed' || message === 'changed' || message === 'cancelled';

/** The app and this person's address on it, or a code for why it can't be used. */
async function openApp(ctx: QueryCtx, app: App, job: Job, person: Person) {
	const adapter = ADAPTERS[app];
	if (!adapter) return { code: 'not_set_up' };
	const ready = await adapter.ready(ctx);
	if (!ready.ok) return { code: ready.code };
	const reach = await adapter.reach(ctx, job, person);
	return reach.ok ? { adapter, to: reach.to } : { code: reach.code };
}

/** The message's My trip link: one for every app it goes through. Null when those links are off or closed. */
async function tripLink(ctx: MutationCtx, job: Job, stay: Doc<'bookings'>, locale: MessageLanguage, now: number): Promise<Pick<Job, 'tripGrantId' | 'tripLink'>> {
	const grant = job.tripGrantId && job.tripLink ? await ctx.db.get(job.tripGrantId) : null;
	if (grant && grant.revokedAt === undefined) return { tripGrantId: job.tripGrantId, tripLink: job.tripLink };
	const base = guestSiteBase();
	const issued = base ? await issueTripLink(ctx, { bookingId: stay._id, scope: 'trip_view', actor: `system:message:${job.message}`, replace: false }, now) : null;
	return { tripGrantId: issued?.grantId, tripLink: base && issued ? tripLinkUrl(base, locale, issued.token) : undefined };
}

/** Whether another message is still to come before this guest arrives, as things are now. */
function moreToCome(subject: StaySubject, config: NotificationConfig, now: number) {
	const { stay, times, flight } = subject;
	return stayRows(['pay', 'trip', 'before', 'arrive'], stay, { config, times, booked: now, flight }).some((row) => row.m.on && row.due !== null);
}

/** Messages with a set time go in daytime, and not right after another message to the same person. */
async function goodTime(ctx: QueryCtx, job: Job, subject: StaySubject, config: NotificationConfig, now: number): Promise<number | null> {
	const gap = config.gapHours * HOUR;
	const talks = await ctx.db.query('notificationJobs').withIndex('by_person_and_due', (q) => q.eq('person', job.person).gt('due', now - gap - 3 * DAY_MS)).order('desc').take(TALKS);
	// The same message about another booking for the same date is one talk: each of someone's five villas has its own.
	const together = (other: Job) => other.message === job.message && other.version === job.version && other.subjectId !== job.subjectId;
	const talked = Math.max(0, ...talks.filter((other) => other._id !== job._id && !together(other)).flatMap((other) => other.tries).filter((item) => item.state !== 'failed' && item.state !== 'skipped').map((item) => item.at));
	// The arrival message says where to go: one that asks for money waits until it went, and the hours between two never make it too late.
	const arrival = job.message === 'pay' ? (await subjectJobs(ctx, 'stay', job.subjectId)).find((other) => other.message === 'arrive' && other.version === job.version && (other.state === 'due' || other.state === 'trying')) : undefined;
	const after = Math.max(talked, arrival?.nextAt ?? 0) + gap, free = job.message === 'arrive' && job.last !== undefined ? Math.min(after, job.last - LAG) : after;
	const at = goTime(resortClock(now), { due: resortClock(job.due), free: resortClock(free), last: job.last === undefined ? Infinity : resortClock(job.last) }, subject.happening, timingRules(config), zoneAhead(subject.person.zone));
	return at === null ? null : fromResortClock(at);
}

/** One step of one job. */
export async function stepJob(ctx: MutationCtx, jobId: Id<'notificationJobs'>, now = Date.now()): Promise<void> {
	const found = await ctx.db.get(jobId);
	// During maintenance nothing moves; the tick picks it up afterwards.
	if (!found || (found.state !== 'due' && found.state !== 'trying') || maintenancePaused()) return;
	const job = withAnswers(found, now);
	const row = await settingsRow(ctx);
	if (!row?.on || job.createdAt < row.since) return await stopJob(ctx, job, 'stopped', now);
	const refusal = await jobRefusal(ctx, job, now), stay = refusal ? null : await jobStay(ctx, job);
	if (refusal || !stay) return await stopJob(ctx, job, refusal ?? 'gone', now);
	const site = await getEffectiveSettings(ctx), config = await readConfig(ctx, row, site), kind = MESSAGE_KINDS[job.message], setting = config.messages[job.message];
	if (!setting.on) return await stopJob(ctx, job, 'off', now);

	const subject = await staySubject(ctx, stay), { person } = subject, locale = languageOf(config.language, stay);
	const last = job.last === undefined ? undefined : resortClock(job.last), clock = resortClock(now), zone = awayZone(clock, subject.happening, person);
	const tries: Tries = [...job.tries], plan = setting.plan ?? config.usual[job.audience];
	let link: Pick<Job, 'tripGrantId' | 'tripLink'> = { tripGrantId: job.tripGrantId, tripLink: job.tripLink }, content: Content | null = null;
	const wait = async (nextAt: number) => await ctx.db.patch(jobId, { ...link, locale, tries, state: tries.some(counts) ? 'trying' : 'due', nextAt, restarts: undefined });
	const skip = (app: App, code: string) => tries.push({ app, at: now, state: 'skipped', code });

	// Each turn starts one app, leaves one out, or stops: at most two turns for each of the few apps.
	for (;;) {
		const move: Move<App> = nextMove(plan, tries.filter(counts).map((item) => ({ ...item, at: resortClock(item.at) })), {
			allowed: config.allowed, own: person.own, ownFirst: config.ownFirst, wait: config.waitMinutes, tells, quiet: config.quiet, night: kind.night, tz: zone, last,
		}, clock);
		if (move.do === 'skip') { skip(move.app, move.code); continue; }
		if (move.do === 'end') break;
		const at = move.do === 'wait' ? move.until : move.at;
		if (at === Infinity) return await wait(now + TRY_LIMIT_MS);
		if (at > clock) {
			await wait(fromResortClock(at));
			return await scheduleStep(ctx, jobId, fromResortClock(at), now);
		}
		if (move.do === 'wait') return await wait(now + TRY_LIMIT_MS);

		const told = outcome(tries, tells) !== 'failed';
		if (row.paused) {
			// It may have reached them already: then this pause leaves nothing to decide.
			if (tries.some((item) => item.state === 'sending')) return await wait(now + TRY_LIMIT_MS);
			if (told) break;
			return await ctx.db.patch(jobId, { ...link, tries, state: 'held', reason: 'paused', nextAt: job.last ?? now + LISTED_MS, restarts: undefined });
		}
		if (kind.night === 'move' && !tries.some((item) => counts(item) && item.state !== 'skipped')) {
			const good = await goodTime(ctx, job, subject, config, now);
			if (good === null) return await stopJob(ctx, { ...job, tries }, 'too_late', now);
			if (good > now) {
				await wait(good);
				return await scheduleStep(ctx, jobId, good, now);
			}
		}
		const { adapter, to, code } = await openApp(ctx, move.app, { ...job, locale }, person);
		if (!adapter) { skip(move.app, code); continue; }
		if (!content) {
			link = await tripLink(ctx, job, stay, locale, now);
			content = await stayContent(ctx, job.message as StayMessage, subject, { locale, link: link.tripLink ?? null, more: job.message === 'confirmed' && moreToCome(subject, config, now), settings: site });
			if (job.message === 'before' || job.message === 'after') await markLifecycleEmail(ctx, stay._id, job.message, now);
		}
		tries.push({ app: move.app, at: now, state: 'sending' });
		await adapter.start(ctx, { ...job, ...link, locale, tries: [...tries] }, to, content);
	}

	const ended: Job = { ...job, ...link }, came = outcome(tries, tells);
	if (came !== 'failed') return await endJob(ctx, ended, { state: came, tries }, now);
	// Nothing on record to reach them by: nobody can call them either.
	if (!person.phone && !person.email) return await endJob(ctx, ended, { state: 'skipped', reason: 'no_contact', tries }, now);
	await endJob(ctx, ended, { state: 'failed', tries, ...(await asksStaff(ctx, job) ? { contactAt: fromResortClock(contactAt(clock, config.quiet, zone, last)) } : {}) }, now);
}

/** An ended email that staff send once more: written anew, as the stay is now and with a link that works. Only that one: no other app follows. */
export async function rewriteEmail(ctx: MutationCtx, jobId: Id<'notificationJobs'>, tryIndex: number, recipient: string, now = Date.now()) {
	const job = await ctx.db.get(jobId), stay = job && await jobStay(ctx, job);
	if (!job || !stay || !job.tries[tryIndex]) return null;
	const config = await readConfig(ctx, await settingsRow(ctx)), subject = await staySubject(ctx, stay), locale = languageOf(config.language, stay);
	const link = await tripLink(ctx, { ...job, tripGrantId: undefined }, stay, locale, now);
	const content = await stayContent(ctx, job.message as StayMessage, subject, { locale, link: link.tripLink ?? null, more: job.message === 'confirmed' && moreToCome(subject, config, now) });
	const envelope = await writeEmail(ctx, recipient, content);
	if (!envelope) return null;
	await ctx.db.patch(jobId, { tries: job.tries.map((item, index) => index === tryIndex ? { app: item.app, at: now, state: 'sending' as const } : item) });
	return { envelope, grantId: link.tripGrantId };
}
