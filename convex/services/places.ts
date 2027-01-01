import { v } from 'convex/values';
import { adminQuery } from '../auth/model';
import { addDays } from '../shared/dates';
import { localDayRange } from '../shared/schedule';
import { refuse } from '../shared/refuse';
import { placeAsk, placeDays, placePersonValidator } from './private/places';

/** A week, in one read. */
const MAX_DAYS = 7;

/**
 * Every place where one to four people fit together, each with their own therapist, on these days (within
 * one week). Ask for the open day first and for the others apart. `people` and `therapists` go into
 * shared/places as they are: `firstPlace` for the place offered first, `teamAt` for a place that was tapped;
 * the save chooses the same way. A start that has passed since the answer came is left out by the caller
 * (`startsIn`). `problem`: these can't be booked at all, and why; `person` says whose it is.
 */
export const openPlaces = adminQuery({
	args: { people: v.array(placePersonValidator), dates: v.array(v.string()) },
	handler: async (ctx, args) => {
		const dates = [...new Set(args.dates)].sort();
		if (!dates.length) refuse('refused', 'Choose a day');
		const days = dates.map(date => localDayRange(date));
		if (dates[dates.length - 1] >= addDays(dates[0], MAX_DAYS)) refuse('refused', `Choose days within ${MAX_DAYS} days`);
		const ask = await placeAsk(ctx, args.people);
		if ('problem' in ask) return { problem: ask.problem, person: ask.person, people: [], choosing: null, beds: null, days: [] };
		// eslint-disable-next-line convex-queries/no-clock -- availability: never offers a time that is over; the page leaves out what passes later (startsIn)
		const now = Date.now();
		return {
			problem: null, person: null,
			people: ask.people.map((person, i) => ({ ...person, can: [...person.can], usesBed: ask.bed[i] })),
			choosing: ask.choosing, beds: ask.beds,
			days: await placeDays(ctx, ask, days, now),
		};
	},
});
