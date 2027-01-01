import { v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { adminQuery, canAccessResortDesk, requireListed, type StaffAccess } from '../auth/model';
import { chatGuestDetails } from '../notifications/model';
import { erasingProfiles } from '../pos/model';
import { addDays } from '../shared/dates';
import { offeredTimes, TIMES_OFFERED } from '../shared/offeredTimes';
import { MAX_TOGETHER, startsIn } from '../shared/places';
import { refuse } from '../shared/refuse';
import { localDayRange } from '../shared/schedule';
import { assertValidIsoDate } from '../shared/validation';
import { freeTimesText } from './private/freeTimes';
import { placeAsk, placeDays } from './private/places';
import { findServiceOption } from './private/serviceCatalog';

/** The days looked through, from the one that was asked for. */
const DAYS = 7;

/** For who may answer this chat and may book a massage: one without the other reads nothing here. */
async function bookingChat(ctx: QueryCtx & { operationsAccess: StaffAccess }, sessionId: Id<'conversations'>) {
	requireListed(ctx.operationsAccess, 'book');
	if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
	return await ctx.db.get(sessionId);
}

/**
 * Three times to send a guest who asks for a massage in a chat, and the words in their language for the reply box. Nothing
 * is held or sent. `starts`: the times staff chose instead; `gone` are those of them that were taken since. `days`: every
 * start that is free, to choose from. Free by the rules of the calendar's empty places, with the beds as for a guest who
 * books online. `after`: the page's clock once everything it was told is over, so it asks anew.
 */
export const offer = adminQuery({
	args: { sessionId: v.id('conversations'), serviceId: v.id('services'), durationMin: v.number(), people: v.number(), from: v.string(), starts: v.optional(v.array(v.number())), after: v.optional(v.number()) },
	handler: async (ctx, { sessionId, serviceId, durationMin, people, from, starts, after = 0 }) => {
		if (!(await bookingChat(ctx, sessionId))) return null;
		assertValidIsoDate(from, 'Day');
		if (!Number.isInteger(people) || people < 1 || people > MAX_TOGETHER) refuse('refused', `Choose 1 to ${MAX_TOGETHER} people`);
		if (starts && starts.length > TIMES_OFFERED) refuse('refused', `Choose up to ${TIMES_OFFERED} times`);
		const { locale } = await chatGuestDetails(ctx, sessionId);
		const ask = await placeAsk(ctx, Array.from({ length: people }, () => ({ serviceId, durationMin })));
		const service = await ctx.db.get(serviceId), option = service && findServiceOption(service, durationMin);
		if ('problem' in ask || !service || !option) return { locale: locale ?? null, problem: 'problem' in ask ? ask.problem : 'Service unavailable', days: [], starts: [] as number[], gone: [] as number[], text: null };
		// eslint-disable-next-line convex-queries/no-clock -- availability: never offers a time that is over
		const now = Math.max(Date.now(), after);
		const days = await placeDays(ctx, ask, Array.from({ length: DAYS }, (_, i) => localDayRange(addDays(from, i))), now, { guest: true });
		const free = days.map(({ date, therapists }) => ({ date, starts: startsIn(therapists.flatMap(({ open }) => open), now) }));
		const open = new Set(free.flatMap(day => day.starts)), chosen = starts ? [...new Set(starts)].sort((a, b) => a - b) : offeredTimes(days, ask.people, ask.choosing, now);
		const there = chosen.filter(start => open.has(start));
		return {
			locale: locale ?? null, problem: null, days: free.filter(day => day.starts.length), starts: chosen, gone: chosen.filter(start => !open.has(start)),
			text: there.length ? freeTimesText(locale ?? 'en', { service, option, people, starts: there }) : null,
		};
	},
});

/** Who a massage booked beside a chat is for, as the chat shows them. Null: the chat is gone, or the customer is being erased. */
export const guest = adminQuery({
	args: { sessionId: v.id('conversations') },
	handler: async (ctx, { sessionId }) => {
		const chat = await bookingChat(ctx, sessionId);
		if (!chat || (await erasingProfiles(ctx, [chat.customerId])).size) return null;
		const { locale } = await chatGuestDetails(ctx, sessionId);
		return {
			name: chat.visitorName ?? '', email: chat.visitorEmail ?? '', ...(locale ? { language: locale } : {}),
			phone: chat.visitorPhone ?? (chat.channel === 'whatsapp' ? chat.visitorContactHandle : undefined) ?? '',
		};
	},
});
