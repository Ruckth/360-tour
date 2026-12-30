import { canonicalPhone } from '../../shared/phone';
import { normalizeEmail } from '../../shared/validation';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { guestSiteBase, isForContact, issueTripLink, markLifecycleEmail, tripLinkUrl } from '../../bookings/model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { Happening } from '../../shared/notifications/rules';
import type { AppointmentMessage, NotificationConfig, StayMessage } from '../../shared/notifications/types';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { appointmentStay, coveredNow, newsOf, jobAppointment, jobStay, languageOf, stayAsWritten } from '../model';
import { alsoStays, gatherStays } from './stayGather';
import { appointmentContent } from './appointmentContent';
import { appointmentHappening, appointmentPerson, gather } from './appointments';
import { stayContent, type Content } from './content';
import { stayPerson, type Person } from './people';
import { aboutStaff } from './staff/about';
import { stayHappening, stayRows, staySubject, type StaySubject } from './subjects';

/** What the engine needs from whatever a job is about: a stay, or appointments of one day. */
type Job = Doc<'notificationJobs'>;
type Link = Pick<Job, 'tripGrantId' | 'tripLink'>;
type Writing = { locale: MessageLanguage; link: string | null; config: NotificationConfig; settings: EffectiveSettings; now: number };

export type About = {
	person: Person;
	happening: Happening;
	locale(config: NotificationConfig): MessageLanguage;
	/** The job with everything its message lists, settled just before it is written; null when that is nothing any more. */
	gather(ctx: MutationCtx, job: Job, now: number): Promise<Job | null>;
	/** The message's My trip link, one for every app it goes through. Empty when it has none. */
	link(ctx: MutationCtx, job: Job, locale: MessageLanguage, now: number): Promise<Link>;
	content(ctx: MutationCtx, job: Job, writing: Writing): Promise<Content>;
	/** It is on its way now. */
	sending(ctx: MutationCtx, job: Job, now: number): Promise<void>;
};

/** The stay's My trip link for this message: a new one once the guest's contact changed since. Null when those links are off or closed. */
async function tripLink(ctx: MutationCtx, job: Job, stay: Doc<'bookings'>, locale: MessageLanguage, now: number): Promise<Link> {
	const grant = job.tripGrantId && job.tripLink ? await ctx.db.get(job.tripGrantId) : null;
	if (grant && grant.revokedAt === undefined && await isForContact(ctx, grant, stay)) return { tripGrantId: job.tripGrantId, tripLink: job.tripLink };
	const base = guestSiteBase();
	const issued = base ? await issueTripLink(ctx, { bookingId: stay._id, scope: 'trip_view', actor: `system:message:${job.message}` }, now) : null;
	return { tripGrantId: issued?.grantId, tripLink: base && issued ? tripLinkUrl(base, locale, issued.token) : undefined };
}

/** Whether an appointment's messages go to the stay's own stored contact: only they may carry its My trip link. */
function isStaysContact(appointment: Doc<'appointments'>, stay: Doc<'bookings'>) {
	const email = normalizeEmail(appointment.guestEmail ?? ''), phone = appointment.guestPhone.trim(), written = (value: string) => canonicalPhone(value) ?? value.trim();
	return (!!email || !!phone) && (!email || email === normalizeEmail(stay.guestEmail ?? '')) && (!phone || written(phone) === written(stay.guestPhone));
}

/** Whether another message is still to come before this guest arrives, as things are now. */
function moreToCome(subject: StaySubject, config: NotificationConfig, now: number) {
	const { stay, times, flight } = subject;
	return stayRows(['pay', 'trip', 'before', 'arrive'], stay, { config, times, booked: now, flight }).some((row) => row.m.on && row.due !== null);
}

async function aboutStay(ctx: MutationCtx, stay: Doc<'bookings'>): Promise<About> {
	const subject = await staySubject(ctx, stay);
	return {
		person: subject.person, happening: subject.happening, locale: (config) => languageOf(config.language, stay),
		gather: (ctx, job, now) => gatherStays(ctx, job, subject, now),
		link: (ctx, job, locale, now) => tripLink(ctx, job, stay, locale, now),
		content: async (ctx, job, { locale, link, config, settings, now }) =>
			stayContent(ctx, job.message as StayMessage, subject, { locale, link, more: job.message === 'confirmed' && moreToCome(subject, config, now), settings, was: job.was, also: await alsoStays(ctx, job, subject) }),
		sending: async (ctx, job, now) => {
			if (job.message === 'confirmed' || job.message === 'changed') await ctx.db.patch(job._id, { wrote: stayAsWritten(stay) });
			if (job.message !== 'before' && job.message !== 'after') return;
			for (const id of [stay._id, ...job.alsoStays ?? []]) await markLifecycleEmail(ctx, id, job.message, now);
		},
	};
}

const heardOf = async (ctx: MutationCtx, appointment: Doc<'appointments'>, now: number, except: Doc<'notificationJobs'>['_id']) => {
	const { heard } = await newsOf(ctx, appointment, now, { except });
	return { was: heard?.start, wasWith: heard?.with };
};

async function aboutAppointment(ctx: MutationCtx, appointment: Doc<'appointments'>): Promise<About> {
	const stay = await appointmentStay(ctx, appointment), person = await appointmentPerson(ctx, appointment, stay);
	return {
		person, happening: await appointmentHappening(ctx, appointment, stay), locale: (config) => config.language === 'guest' ? person.locale : 'en',
		gather: (ctx, job, now) => gather(ctx, job, appointment, now),
		link: (ctx, job, locale, now) => stay && stay.status !== 'cancelled' && isStaysContact(appointment, stay) ? tripLink(ctx, job, stay, locale, now) : Promise.resolve({ tripGrantId: undefined, tripLink: undefined }),
		content: async (ctx, job, { locale, link, settings, now }) => {
			// The start the message is about: a cancelled one may have another by now.
			const listed = await Promise.all((await coveredNow(ctx, job, now)).map(async (item) => ({
				...item.appointment, start: item.at,
				// When it was, as the guest last heard it: a moved one says so.
				...(job.message === 'moved' ? await heardOf(ctx, item.appointment, now, job._id) : {}),
			})));
			return appointmentContent(ctx, job.message as AppointmentMessage, listed, { locale, person, settings, now, link });
		},
		sending: async () => {},
	};
}

/** Who to call about a job and when its visit is, read with no more than that needs: it is asked about broken ones too. */
export async function contactOf(ctx: QueryCtx, job: Job): Promise<Pick<About, 'person' | 'happening'> | null> {
	if (job.subjectType === 'appointment') {
		const appointment = await jobAppointment(ctx, job);
		if (!appointment) return null;
		const stay = await appointmentStay(ctx, appointment);
		return { person: await appointmentPerson(ctx, appointment, stay), happening: await appointmentHappening(ctx, appointment, stay) };
	}
	const stay = await jobStay(ctx, job);
	return stay && { person: stayPerson(stay), happening: await stayHappening(ctx, stay) };
}

export async function aboutJob(ctx: MutationCtx, job: Job): Promise<About | null> {
	if (job.audience === 'staff') return await aboutStaff(ctx, job);
	if (job.subjectType === 'appointment') {
		const appointment = await jobAppointment(ctx, job);
		return appointment && await aboutAppointment(ctx, appointment);
	}
	const stay = await jobStay(ctx, job);
	return stay && await aboutStay(ctx, stay);
}
