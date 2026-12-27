import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { confirmTripLink, emailStayEvent, withdrawTripLink } from '../../bookings/model';
import { maintenancePaused } from '../../lib/maintenance';
import { getEffectiveSettings } from '../../settings/model';
import { fromResortClock, resortClock, zoneAhead } from '../../shared/notifications/clock';
import { awayHours, contactAt, HOUR, isQuiet, nextMove, outcome, type Move } from '../../shared/notifications/rules';
import { configFrom, MESSAGE_KINDS, TELLS, timingRules, type App, type NotificationConfig, type StayEvent } from '../../shared/notifications/types';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { DAY_MS } from '../../shared/time';
import { counts, jobRefusal, jobStay, scheduleStep, settingsRow, TRY_LIMIT_MS } from '../model';
import { ADAPTERS } from './apps';
import { writeEmail } from './apps/email';
import { aboutJob, type About } from './about';
import { type Content } from './content';
import type { Person } from './people';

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
/** One that may have arrived stays at least this long: for a last-minute message, its own end is when staff first see it. */
const UNSURE_LISTED_MS = DAY_MS;
/** Ends that leave the news as it is: a guest who may not have it still has to hear it, from staff. */
const STILL_NEWS = new Set(['too_late', 'stopped', 'off']);
/** Messages to the same person looked at for the hours between two. */
const TALKS = 50;

/** The owner's settings in force; those before the owner saved any when there is no row. */
export async function readConfig(ctx: QueryCtx, row: Doc<'notificationSettings'> | null, site?: EffectiveSettings): Promise<NotificationConfig> {
	return configFrom(row?.config, (site ?? await getEffectiveSettings(ctx)).bookingRules);
}

/** Ends a job. Its My trip link goes with it: the guest's older one stops only when this one reached them. */
export async function endJob(ctx: MutationCtx, job: Job, end: Pick<Job, 'state'> & Partial<Pick<Job, 'reason' | 'tries' | 'contactAt'>>, now: number) {
	const link = job.tripGrantId && (end.state === 'sent' || end.state === 'unsure') ? await linkCame(ctx, job._id, end.tries ?? job.tries) : 'no';
	if (job.tripGrantId) {
		if (link === 'yes' && end.state === 'sent') await confirmTripLink(ctx, job.tripGrantId, now);
		else if (link === 'no') await withdrawTripLink(ctx, job.tripGrantId);
	}
	const least = end.state === 'unsure' || job.contactAt !== undefined ? UNSURE_LISTED_MS : 0;
	const listed = end.state === 'failed' || end.contactAt !== undefined ? Math.max(job.last ?? now + LISTED_MS, (end.contactAt ?? now) + least) : now;
	await ctx.db.patch(job._id, { reason: undefined, contactAt: undefined, ...end, nextAt: listed, tripLink: undefined, ...(link === 'no' ? { tripGrantId: undefined } : {}) });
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

/** The email with an ended message's My trip link came back, and no other app gave it: nobody has it, so the one it replaced opens again. */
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
/** When staff should contact this guest, from now on. */
const staffTime = (job: Job, person: Person, config: NotificationConfig, now: number) =>
	fromResortClock(contactAt(resortClock(now), config.quiet, zoneAhead(person.zone), job.last === undefined ? undefined : resortClock(job.last)));
const reachable = (person: Person) => Boolean(person.phone || person.email);

/**
 * Ends a message that must not go (any more), or says what became of it when it went already. When the owner
 * stopped sending, the guest still hears what happened to their booking, by today's email.
 */
export async function stopJob(ctx: MutationCtx, job: Job, reason: string, now: number) {
	// The answer of a try on its way still comes, or the time for it runs out.
	if (job.tries.some((item) => item.state === 'sending')) return await ctx.db.patch(job._id, { tries: job.tries, nextAt: now + TRY_LIMIT_MS });
	const came = outcome(job.tries, tells), untold = came === 'failed' && reason === 'stopped' && !job.tries.some((item) => counts(item) && item.state === 'failed');
	if (untold && isEvent(job.message) && !await jobRefusal(ctx, job, now)) await emailStayEvent(ctx, (await jobStay(ctx, job))!._id, job.message);
	// On the staff list already, and now it is known that it did not arrive: it stays there.
	if (came === 'failed' && job.contactAt !== undefined && STILL_NEWS.has(reason)) return await endJob(ctx, job, { state: 'failed', tries: job.tries, contactAt: job.contactAt }, now);
	const about = came === 'unsure' && STILL_NEWS.has(reason) && MESSAGE_KINDS[job.message].call ? await aboutJob(ctx, job) : null;
	if (about && reachable(about.person)) {
		const config = await readConfig(ctx, await settingsRow(ctx)), proof = proofUntil(job, job.tries, config);
		if (proof > now) {
			await ctx.db.patch(job._id, { tries: job.tries, nextAt: proof });
			return await scheduleStep(ctx, job._id, proof, now);
		}
		return await endJob(ctx, job, { state: came, tries: job.tries, contactAt: staffTime(job, about.person, config, now) }, now);
	}
	await endJob(ctx, job, came === 'failed' ? { state: 'skipped', reason, tries: job.tries } : { state: came, tries: job.tries }, now);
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

/** Messages with a set time go in daytime, and not right after another message to the same person. */
async function goodTime(ctx: QueryCtx, job: Job, about: About, config: NotificationConfig, now: number): Promise<number | null> {
	const gap = config.gapHours * HOUR, zone = zoneAhead(about.person.zone), rules = timingRules(config);
	const talks = await ctx.db.query('notificationJobs').withIndex('by_person_and_due', (q) => q.eq('person', job.person).gt('due', now - gap - 3 * DAY_MS)).order('desc').take(TALKS);
	const talked = Math.max(0, ...talks.filter((other) => other._id !== job._id).flatMap((other) => other.tries).filter((item) => item.state !== 'failed' && item.state !== 'skipped').map((item) => item.at));
	const from = resortClock(Math.max(now, talked + gap));
	const at = contactAt(from, config.quiet, awayHours(from, about.happening, rules, zone) ? zone : 0, job.last === undefined ? undefined : resortClock(job.last));
	return isQuiet(at, config.quiet) || (job.last !== undefined && fromResortClock(at) > job.last) ? null : fromResortClock(at);
}

/** One step of one job. */
export async function stepJob(ctx: MutationCtx, jobId: Id<'notificationJobs'>, now = Date.now()): Promise<void> {
	const stored = await ctx.db.get(jobId);
	// During maintenance nothing moves; the tick picks it up afterwards.
	if (!stored || maintenancePaused()) return;
	const found = await dropLostLink(ctx, stored);
	if (found.state !== 'due' && found.state !== 'trying') return;
	// No answer by now means none is coming: it may have gone out, so not on this app again.
	const silent = (item: Tries[number]) => item.state === 'sending' && now - item.at >= TRY_LIMIT_MS;
	for (const [index, item] of found.tries.entries()) if (silent(item)) await ADAPTERS[item.app]?.forget?.(ctx, jobId, index);
	const job: Job = { ...found, tries: found.tries.map((item) => silent(item) ? { ...item, state: 'unsure' as const, code: 'no_answer' } : item) };
	const row = await settingsRow(ctx);
	if (!row?.on || job.createdAt < row.since) return await stopJob(ctx, job, 'stopped', now);
	const refusal = await jobRefusal(ctx, job, now), about = refusal ? null : await aboutJob(ctx, job);
	if (refusal || !about) return await stopJob(ctx, job, refusal ?? 'gone', now);
	const site = await getEffectiveSettings(ctx), config = await readConfig(ctx, row, site), kind = MESSAGE_KINDS[job.message], setting = config.messages[job.message];
	if (!setting.on) return await stopJob(ctx, job, 'off', now);

	const together = await about.gatherUntil(ctx, job, now);
	if (together !== null) {
		await ctx.db.patch(jobId, { nextAt: together });
		return await scheduleStep(ctx, jobId, together, now);
	}
	const { person } = about, locale = about.locale(config);
	const zone = zoneAhead(person.zone), last = job.last === undefined ? undefined : resortClock(job.last), clock = resortClock(now);
	const tries: Tries = [...job.tries], plan = setting.plan ?? config.usual[job.audience];
	let link: Pick<Job, 'tripGrantId' | 'tripLink'> = { tripGrantId: job.tripGrantId, tripLink: job.tripLink }, content: Content | null = null, gathered: Job | null = null;
	const wait = async (nextAt: number) => await ctx.db.patch(jobId, { ...link, locale, tries, state: tries.some(counts) ? 'trying' : 'due', nextAt });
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
			// One that went out already is staff's to ask about as soon as it is of no more use, not when the next app would be up.
			const next = Math.min(fromResortClock(at), outcome(tries, tells) === 'failed' ? Infinity : pastUse(gathered ?? job));
			await wait(next);
			return await scheduleStep(ctx, jobId, next, now);
		}
		if (move.do === 'wait') return await wait(now + TRY_LIMIT_MS);

		const told = outcome(tries, tells) !== 'failed';
		if (row.paused) {
			// It may have reached them already: then this pause leaves nothing to decide.
			if (tries.some((item) => item.state === 'sending')) return await wait(now + TRY_LIMIT_MS);
			if (told) break;
			return await ctx.db.patch(jobId, { ...link, tries, state: 'held', reason: 'paused', nextAt: job.last ?? now + LISTED_MS });
		}
		if (kind.night === 'move' && !tries.some((item) => counts(item) && item.state !== 'skipped')) {
			const good = await goodTime(ctx, job, about, config, now);
			if (good === null) return await stopJob(ctx, { ...job, tries }, 'too_late', now);
			if (good > now) {
				await wait(good);
				return await scheduleStep(ctx, jobId, good, now);
			}
		}
		// From here on the message is this day's: what else it lists is settled before any app is asked.
		gathered ??= await about.gather(ctx, job, now);
		const { adapter, to, code } = await openApp(ctx, move.app, { ...gathered, locale }, person);
		if (!adapter) { skip(move.app, code); continue; }
		if (!content) {
			link = await about.link(ctx, job, locale, now);
			content = await about.content(ctx, gathered, { locale, link: link.tripLink ?? null, config, settings: site, now });
			await about.sending(ctx, job, now);
		}
		tries.push({ app: move.app, at: now, state: 'sending' });
		const unable = await adapter.start(ctx, { ...gathered, ...link, locale, tries: [...tries] }, to, content);
		if (unable) { tries.pop(); skip(move.app, unable.code); }
	}

	const ended: Job = { ...(gathered ?? job), ...link }, came = outcome(tries, tells);
	// Nothing on record to reach them by: nobody can call them either.
	const call = kind.call && reachable(person);
	if (came === 'failed' && !reachable(person)) return await endJob(ctx, ended, { state: 'skipped', reason: 'no_contact', tries }, now);
	if (came === 'unsure' && call) {
		const proof = proofUntil(ended, tries, config);
		if (proof > now) {
			await wait(proof);
			return await scheduleStep(ctx, jobId, proof, now);
		}
	}
	await endJob(ctx, ended, { state: came, tries, ...(came !== 'sent' && call ? { contactAt: staffTime(ended, person, config, now) } : {}) }, now);
}

/** An ended email that staff send once more: written anew, as the booking is now and with a link that works. Only that one: no other app follows. */
export async function rewriteEmail(ctx: MutationCtx, jobId: Id<'notificationJobs'>, tryIndex: number, recipient: string, now = Date.now()) {
	const found = await ctx.db.get(jobId), about = found && await aboutJob(ctx, found);
	if (!found || !about || !found.tries[tryIndex]) return null;
	const config = await readConfig(ctx, await settingsRow(ctx)), locale = about.locale(config), job = await about.gather(ctx, found, now);
	const link = await about.link(ctx, { ...job, tripGrantId: undefined }, locale, now);
	const content = await about.content(ctx, job, { locale, link: link.tripLink ?? null, config, settings: await getEffectiveSettings(ctx), now });
	const envelope = await writeEmail(ctx, recipient, content);
	if (!envelope) return null;
	// The first copy may well have arrived: its link is theirs, whatever becomes of this one.
	await ctx.db.patch(jobId, {
		tries: job.tries.map((item, index) => index === tryIndex ? { app: item.app, at: now, state: 'sending' as const } : item), ...(wentOut(found.tries[tryIndex]) ? { tripGrantId: undefined } : {}),
	});
	return { envelope, grantId: link.tripGrantId };
}
