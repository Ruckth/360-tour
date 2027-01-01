import { v } from 'convex/values';
import { adminQuery } from '../auth/model';
import { addDays } from '../shared/dates';
import { localDayRange } from '../shared/schedule';
import { refuse } from '../shared/refuse';
import { assertValidIsoDate } from '../shared/validation';
import { placeAsk, placeDays, placePersonValidator } from './private/places';
import { nextDayFor, roomFor, shorterFor } from './private/waysOut';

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

/**
 * What to do when these people fit nowhere at the time that was wanted (`near`), or with `all` nowhere that day at all: the one
 * other booking that could make room (`makeRoom` of the save), a shorter length with its price, and the next day with places.
 * `from`, `to`: the hours of the day they can come. Asked only once somebody is there, never while a calendar opens.
 */
export const waysOut = adminQuery({
	args: { people: v.array(placePersonValidator), date: v.string(), near: v.optional(v.number()), from: v.number(), to: v.number(), all: v.boolean() },
	handler: async (ctx, { people, date, near, from, to, all }) => {
		assertValidIsoDate(date, 'Day');
		const ask = await placeAsk(ctx, people);
		if ('problem' in ask || ask.rest) return { room: null, shorter: null, next: null };
		// eslint-disable-next-line convex-queries/no-clock -- availability: a time that is over can't be had, and an online payment that is running keeps its therapist
		const now = Date.now(), wish = { date, from, to };
		const room = near === undefined && !all ? null : await roomFor(ctx, ask, wish, { near, anyTime: all }, now);
		return { room, shorter: all ? await shorterFor(ctx, ask, people, wish, now) : null, next: all ? await nextDayFor(ctx, ask, wish, now) : null };
	},
});
