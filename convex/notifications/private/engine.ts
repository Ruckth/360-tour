import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { emailStayEvent, withdrawTripLink } from '../../bookings/model';
import { maintenancePaused } from '../../lib/maintenance';
import { getEffectiveSettings } from '../../settings/model';
import { fromResortClock, resortClock, zoneAhead } from '../../shared/notifications/clock';
import { awayHours, contactAt, goTime, HOUR, LAG, nextMove, outcome, type Happening, type Move, type Zone } from '../../shared/notifications/rules';
import { configFrom, MESSAGE_KINDS, TELLS, timingRules, type App, type NotificationConfig, type StayEvent } from '../../shared/notifications/types';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { resortDayOf } from '../../shared/notifications/appointment';
import { DAY_MS } from '../../shared/time';
import { correctsEarlier, counts, isAppointmentNews, isLook, jobRefusal, jobStay, lookAgain, noteKnown, noteTold, reopenStays, scheduleStep, subjectJobs, TRY_LIMIT_MS, waitsForUndo, wasTried } from '../model';
import { ADAPTERS } from './apps';
import { writeEmail } from './apps/email';
import { aboutJob, contactOf, type About } from './about';
import { decide, wasReminded } from './appointments';
import { staffEnded } from './staff/fallback';
import { cannotWait } from './staff/refusal';
import { type Content } from './content';
import type { Person } from './people';
import { settingsRow } from './settingsRow';

/**
 * One message, step by step: whether it may still go, when, and on which app. A step runs when a job is made,
 * when a try ends and when a wait is over; each reads everything anew, so running one twice changes nothing.
 */
type Job = Doc<'notificationJobs'>;
type Tries = Job['tries'];

const tells = (app: App) => ADAPTERS[app]?.tells ?? TELLS[app];
/** Minutes a message gets to show that it arrived before staff should ask, when no next app waits for it. */
const PROOF_MIN = 30;
/** How long a message no app delivered stays on the list for staff when it has no end of its own. */
const LISTED_MS = 7 * DAY_MS;
/** Ends that leave the news as it is: a guest who may not have it still has to hear it, from staff. */
const STILL_NEWS = new Set(['too_late', 'stopped', 'off']);
/** Messages to the same person looked at for the hours between two. */
const TALKS = 50;

/** The owner's settings in force; those before the owner saved any when there is no row. */
export async function readConfig(ctx: QueryCtx, row: Doc<'notificationSettings'> | null, site?: EffectiveSettings): Promise<NotificationConfig> {
	return configFrom(row?.config, (site ?? await getEffectiveSettings(ctx)).bookingRules);
}

/** The job, with an end for each try that waited too long: no answer is coming, and it may have gone out, so not on this app again. */
export async function withAnswers(ctx: MutationCtx, job: Job, now: number): Promise<Job> {
	const silent = (item: Tries[number]) => item.state === 'sending' && now - item.at >= TRY_LIMIT_MS;
	for (const [index, item] of job.tries.entries()) if (silent(item)) await ADAPTERS[item.app]?.forget?.(ctx, job._id, index);
	return { ...job, tries: job.tries.map((item) => silent(item) ? { ...item, state: 'unsure' as const, code: 'no_answer' } : item) };
}

/** Ends a job. A My trip link nobody can have goes with it. */
export async function endJob(ctx: MutationCtx, job: Job, end: Pick<Job, 'state'> & Partial<Pick<Job, 'reason' | 'tries' | 'contactAt'>>, now: number) {
	const link = job.tripGrantId && (end.state === 'sent' || end.state === 'unsure') ? await linkCame(ctx, job._id, end.tries ?? job.tries) : 'no';
	if (job.tripGrantId && link === 'no') await withdrawTripLink(ctx, job.tripGrantId);
	// On the list while it is of use, and for a day at least, so that someone sees it.
	const listed = end.state === 'failed' || end.contactAt !== undefined ? Math.max(job.last ?? now + LISTED_MS, (end.contactAt ?? now) + DAY_MS) : now;
	await ctx.db.patch(job._id, { reason: undefined, contactAt: undefined, restarts: undefined, ...end, nextAt: listed, tripLink: undefined, ...(link === 'no' ? { tripGrantId: undefined } : {}) });
	if (job.audience === 'staff') await staffEnded(ctx, job._id);
}

/** Whether the guest has this message's My trip link: not every app's text gives it. */
async function linkCame(ctx: QueryCtx, jobId: Job['_id'], tries: Tries): Promise<'yes' | 'maybe' | 'no'> {
	let came: 'maybe' | 'no' = 'no';
	for (const [index, item] of tries.entries()) {
		if (item.state === 'failed' || item.state === 'skipped' || !(await ADAPTERS[item.app]?.gaveLink?.(ctx, jobId, index) ?? true)) continue;
		if (outcome([item], tells) === 'sent') return 'yes';
		came = 'maybe';
	}
	return came;
}

/** The email with an ended message's My trip link came back, and no other app gave it: nobody has it, so it goes. */
async function dropLostLink(ctx: MutationCtx, job: Job): Promise<Job> {
	if (!job.tripGrantId || job.tripLink || await linkCame(ctx, job._id, job.tries) !== 'no') return job;
	await withdrawTripLink(ctx, job.tripGrantId);
	await ctx.db.patch(job._id, { tripGrantId: undefined });
	return { ...job, tripGrantId: undefined };
}

const wentOut = (item: Tries[number]) => item.state === 'sent' || item.state === 'unsure';
/** Until when a message that went out may still show that it arrived: the usual wait, but not past the time it is of use. */
const proofUntil = (job: Job, tries: Tries, config: NotificationConfig) =>
	Math.min(Math.max(...tries.filter(wentOut).map((item) => item.at)) + (config.waitMinutes || PROOF_MIN) * 60_000, pastUse(job));
/** The first moment a message is of no more use. */
const pastUse = (job: Job) => (job.last ?? Infinity) + 1;
const reachable = (person: Person) => Boolean(person.phone || person.email);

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
	// What it was to say of the guest's other stays never went: each of those gets its own after all.
	if (came === 'failed' && reason !== 'stopped') await reopenStays(ctx, job, now);
	if (untold && isEvent(job.message) && !await jobRefusal(ctx, job, now)) await emailStayEvent(ctx, (await jobStay(ctx, job))!._id, job.message);
	// On the staff list already, and now it is known that it did not arrive: it stays there.
	if (came === 'failed' && job.contactAt !== undefined && STILL_NEWS.has(reason)) return await endJob(ctx, job, { state: 'failed', tries: job.tries, contactAt: job.contactAt }, now);
	const about = came === 'unsure' && STILL_NEWS.has(reason) && await asksStaff(ctx, job, now) ? await contactOf(ctx, job) : null;
	if (about && reachable(about.person)) {
		const config = await readConfig(ctx, await settingsRow(ctx)), proof = proofUntil(job, job.tries, config);
		if (proof <= now) return await endJob(ctx, job, { state: came, tries: job.tries, contactAt: staffTime(about, config, now, job.last) }, now);
		if (job.nextAt === proof) return;
		await ctx.db.patch(job._id, { tries: job.tries, nextAt: proof, restarts: undefined });
		return await scheduleStep(ctx, job._id, proof, now);
	}
	if (came !== 'failed') return await endJob(ctx, job, { state: came, tries: job.tries }, now);
	// It was due, and the guest never heard of it: someone has to tell them.
	const missed = reason === 'too_late' || reason === 'unreached' ? await asksStaff(ctx, job, now) : reason === 'off' && await correctsEarlier(ctx, job, now);
	const contact = missed ? await contactTime(ctx, job, now) : null;
	await endJob(ctx, job, { ...(contact === null ? { state: 'skipped' } : { state: 'failed', contactAt: contact }), reason, tries: job.tries }, now);
	// What it lists has changed since an app was asked, or still has to be told: each gets a look (one that never asked an app had it in `decide`).
	if (isAppointmentNews(job.message) && wasTried(job) && reason !== 'stopped') await lookAgain(ctx, (job.covers ?? []).map((item) => item.id), now);
}
/** Whether staff contact the guest when no app works, or none can tell: for the arrival message only when it went in place of "coming up", which asks for that. */
async function asksStaff(ctx: QueryCtx, job: Job, now: number): Promise<boolean> {
	if (job.message !== 'arrive') return (MESSAGE_KINDS[job.message].call || await correctsEarlier(ctx, job, now)) && !await wasReminded(ctx, job);
	return !(await subjectJobs(ctx, 'stay', job.subjectId)).some((other) => other.message === 'before' && other.version === job.version && (other.state === 'failed' || wasTried(other)));
}
/** The guest's own clock while they are not here with us: for the next app, and for staff who call. */
function awayZone(clock: number, happening: Happening, person: Person): Zone {
	const zone = zoneAhead(person.zone);
	return awayHours(clock, happening, { clock: 'guest' }, zone) ? zone : 0;
}
/** When staff should contact a guest, from now on: the next daytime for both, but before `last` while that is still to come. */
function staffTime({ person, happening }: Pick<About, 'person' | 'happening'>, { quiet }: NotificationConfig, now: number, last?: number): number {
	const clock = resortClock(now);
	return fromResortClock(contactAt(clock, quiet, awayZone(clock, happening, person), last === undefined || now > last ? undefined : resortClock(last)));
}
/** When staff should contact the guest of a message that is over its time; null when nothing says how. */
async function contactTime(ctx: QueryCtx, job: Job, now: number): Promise<number | null> {
	const about = await contactOf(ctx, job);
	return about && reachable(about.person) ? staffTime(about, await readConfig(ctx, await settingsRow(ctx)), now) : null;
}
const isEvent = (message: Job['message']): message is StayEvent => message === 'confirmed' || message === 'changed' || message === 'cancelled';

/** The app and this person's address on it, or a code for why it can't be used. */
export async function openApp(ctx: QueryCtx, app: App, job: Job, person: Person) {
	const adapter = ADAPTERS[app];
	// A WhatsApp yes is a guest's: staff have none.
	if (!adapter || (job.audience === 'staff' && app === 'whatsapp')) return { code: 'not_set_up' };
	const ready = await adapter.ready(ctx);
	if (!ready.ok) return { code: ready.code };
	const reach = await adapter.reach(ctx, job, person);
	return reach.ok ? { adapter, to: reach.to } : { code: reach.code };
}

/** The day a message is about: the stay's date, or the resort day of the appointment. */
const dateOf = ({ subjectType, version }: Job) => subjectType === 'appointment' ? resortDayOf(Number(version)) : version;

/** Messages with a set time go in daytime, and not right after another message to the same person. */
async function goodTime(ctx: QueryCtx, job: Job, about: About, config: NotificationConfig, now: number): Promise<number | null> {
	const gap = config.gapHours * HOUR;
	const talks = await ctx.db.query('notificationJobs').withIndex('by_person_and_due', (q) => q.eq('person', job.person).gt('due', now - gap - 3 * DAY_MS)).order('desc').take(TALKS);
	// The same message about another booking or appointment for the same date is one talk: each of someone's five villas has its own.
	const together = (other: Job) => other.message === job.message && other.subjectId !== job.subjectId && dateOf(other) === dateOf(job);
	const talked = Math.max(0, ...talks.filter((other) => other._id !== job._id && !together(other)).flatMap((other) => other.tries).filter((item) => item.state !== 'failed' && item.state !== 'skipped').map((item) => item.at));
	// The arrival message says where to go: one that asks for money waits until it went. The hours between two never
	// make the arrival message too late, nor one about an appointment.
	const arrival = job.message === 'pay' ? (await subjectJobs(ctx, 'stay', job.subjectId)).find((other) => other.message === 'arrive' && other.version === job.version && (other.state === 'due' || other.state === 'trying')) : undefined;
	const after = Math.max(talked, arrival?.nextAt ?? 0) + gap, kept = job.message === 'arrive' || job.subjectType === 'appointment';
	const free = kept && job.last !== undefined ? Math.min(after, job.last - LAG) : after;
	const at = goTime(resortClock(now), { due: resortClock(job.due), free: resortClock(free), last: job.last === undefined ? Infinity : resortClock(job.last) }, about.happening, timingRules(config), zoneAhead(about.person.zone));
	return at === null ? null : fromResortClock(at);
}

/** One step of one job. */
export async function stepJob(ctx: MutationCtx, jobId: Id<'notificationJobs'>, now = Date.now()): Promise<void> {
	const stored = await ctx.db.get(jobId);
	// During maintenance nothing moves; the tick picks it up afterwards.
	if (!stored || maintenancePaused()) return;
	// A later save put it off: it has a step of its own then.
	if (waitsForUndo(stored, now)) return;
	const found = await dropLostLink(ctx, stored);
	if (found.state !== 'due' && found.state !== 'trying') return;
	let job = await withAnswers(ctx, found, now);
	const row = await settingsRow(ctx);
	if (!row?.on || job.createdAt < row.since) return await stopJob(ctx, job, 'stopped', now);
	const site = await getEffectiveSettings(ctx), config = await readConfig(ctx, row, site);
	if (isLook(job)) {
		const decision = await decide(ctx, job, config, now);
		if ('wait' in decision) {
			await ctx.db.patch(jobId, { nextAt: decision.wait, restarts: undefined });
			return await scheduleStep(ctx, jobId, decision.wait, now);
		}
		if ('stop' in decision) return await stopJob(ctx, decision.job, decision.stop, now);
		job = decision.job;
	}
	const refusal = await jobRefusal(ctx, job, now), about = refusal ? null : await aboutJob(ctx, job);
	if (refusal || !about) return await stopJob(ctx, job, refusal ?? 'gone', now);
	const kind = MESSAGE_KINDS[job.message], setting = config.messages[job.message];
	if (!setting.on) return await stopJob(ctx, job, 'off', now);

	const { person } = about, locale = about.locale(config);
	const last = job.last === undefined ? undefined : resortClock(job.last), clock = resortClock(now), zone = awayZone(clock, about.happening, person);
	const tries: Tries = [...job.tries], plan = setting.plan ?? config.usual[job.audience];
	let link: Pick<Job, 'tripGrantId' | 'tripLink'> = { tripGrantId: job.tripGrantId, tripLink: job.tripLink }, content: Content | null = null, gathered: Job | null = null;
	const night = job.audience === 'staff' && await cannotWait(ctx, job, { quiet: config.quiet, checkInTime: site.checkInTime }, now) ? 'send' : kind.night;
	const wait = async (nextAt: number) => await ctx.db.patch(jobId, { ...link, locale, tries, state: tries.some(counts) ? 'trying' : 'due', nextAt, restarts: undefined });
	const skip = (app: App, code: string) => tries.push({ app, at: now, state: 'skipped', code });

	// Each turn starts one app, leaves one out, or stops: at most two turns for each of the few apps.
	for (;;) {
		const move: Move<App> = nextMove(plan, tries.filter(counts).map((item) => ({ ...item, at: resortClock(item.at) })), {
			allowed: config.allowed, own: person.own, ownFirst: config.ownFirst, wait: config.waitMinutes, tells, quiet: config.quiet, night, tz: zone, last,
		}, clock);
		if (move.do === 'skip') { skip(move.app, move.code); continue; }
		if (move.do === 'end') break;
		const at = move.do === 'wait' ? move.until : move.at;
		if (at === Infinity) return await wait(now + TRY_LIMIT_MS);
		if (at > clock) {
			// One that went out already is staff's to ask about as soon as it is of no more use, not when the next app would be up.
			const next = Math.min(fromResortClock(at), outcome(tries, tells) === 'failed' ? Infinity : pastUse(gathered ?? job));
			await wait(next);
			return await scheduleStep(ctx, jobId, next, now);
		}
		if (move.do === 'wait') return await wait(now + TRY_LIMIT_MS);

		const told = outcome(tries, tells) !== 'failed';
		// Staff alerts go on through a pause: it holds what guests get.
		if (row.paused && job.audience === 'guest') {
			// It may have reached them already: then this pause leaves nothing to decide.
			if (tries.some((item) => item.state === 'sending')) return await wait(now + TRY_LIMIT_MS);
			if (told) break;
			return await ctx.db.patch(jobId, { ...link, tries, state: 'held', reason: 'paused', nextAt: job.last ?? now + LISTED_MS, restarts: undefined });
		}
		if (night === 'move' && !tries.some((item) => counts(item) && item.state !== 'skipped')) {
			const good = await goodTime(ctx, job, about, config, now);
			if (good === null) return await stopJob(ctx, { ...job, tries }, 'too_late', now);
			if (good > now) {
				await wait(good);
				return await scheduleStep(ctx, jobId, good, now);
			}
		}
		// From here on the message is this day's: what else it lists is settled before any app is asked.
		gathered ??= await about.gather(ctx, job, now);
		if (!gathered) return await stopJob(ctx, { ...job, tries }, 'replaced', now);
		const { adapter, to, code } = await openApp(ctx, move.app, { ...gathered, locale }, person);
		if (!adapter) { skip(move.app, code); continue; }
		if (!content) {
			link = await about.link(ctx, job, locale, now);
			content = await about.content(ctx, gathered, { locale, link: link.tripLink ?? null, config, settings: site, now });
			await about.sending(ctx, gathered, now);
		}
		tries.push({ app: move.app, at: now, state: 'sending' });
		const unable = await adapter.start(ctx, { ...gathered, ...link, locale, tries: [...tries] }, to, content);
		if (unable) { tries.pop(); skip(move.app, unable.code); continue; }
		if (job.subjectType === 'appointment') await noteTold(ctx, jobId, gathered.covers ?? [], now, { by: tries.length - 1 });
	}

	const ended: Job = { ...(gathered ?? job), ...link }, came = outcome(tries, tells);
	// No app could even be asked: they know of the booking from making it.
	if (job.message === 'booked' && !wasTried({ ...job, tries })) await noteKnown(ctx, jobId, ended.covers ?? [], now);
	// Nothing on record to reach them by: nobody can call them either.
	// Staff are never on the list of guests to contact: theirs ends as what became of it.
	if (came === 'failed' && job.audience === 'guest' && !reachable(person)) return await endJob(ctx, ended, { state: 'skipped', reason: 'no_contact', tries }, now);
	// An earlier reminder reached them: this one is nothing to call about.
	if (came === 'failed' && await wasReminded(ctx, ended)) return await endJob(ctx, ended, { state: 'skipped', reason: 'reminded', tries }, now);
	const call = job.audience === 'guest' && came !== 'sent' && reachable(person) && await asksStaff(ctx, ended, now);
	if (came === 'unsure' && call) {
		const proof = proofUntil(ended, tries, config);
		if (proof > now) {
			await wait(proof);
			return await scheduleStep(ctx, jobId, proof, now);
		}
	}
	await endJob(ctx, ended, { state: came, tries, ...(call ? { contactAt: staffTime(about, config, now, ended.last) } : {}) }, now);
}

/** An ended email that staff send once more: written anew, as the booking is now and with a link that works. Only that one: no other app follows. */
export async function rewriteEmail(ctx: MutationCtx, jobId: Id<'notificationJobs'>, tryIndex: number, recipient: string, now = Date.now()) {
	const found = await ctx.db.get(jobId), about = found && await aboutJob(ctx, found);
	if (!found || !about || !found.tries[tryIndex]) return null;
	const config = await readConfig(ctx, await settingsRow(ctx)), locale = about.locale(config), job = await about.gather(ctx, found, now);
	if (!job) return null;
	const link = await about.link(ctx, { ...job, tripGrantId: undefined }, locale, now);
	const content = await about.content(ctx, job, { locale, link: link.tripLink ?? null, config, settings: await getEffectiveSettings(ctx), now });
	const envelope = await writeEmail(ctx, recipient, content);
	if (!envelope) return null;
	await about.sending(ctx, job, now);
	if (job.subjectType === 'appointment') await noteTold(ctx, jobId, job.covers ?? [], now, { by: tryIndex });
	// The first copy may well have arrived: its link is theirs, whatever becomes of this one.
	await ctx.db.patch(jobId, {
		tries: job.tries.map((item, index) => index === tryIndex ? { app: item.app, at: now, state: 'sending' as const } : item), ...(wentOut(found.tries[tryIndex]) ? { tripGrantId: undefined } : {}),
	});
	return { envelope, grantId: link.tripGrantId };
}
