/**
 * Asia/Bangkok is UTC+7 with no DST. Use fixed arithmetic: zone-aware helpers returned
 * UTC clock times in the Convex production runtime.
 */
export const RESORT_OFFSET_MS = 7 * 60 * 60_000;
/** The resort clock's zone name, as guests read it next to check-in and check-out times. */
export const RESORT_TIME_ZONE = 'Asia/Bangkok';

/** The resort's calendar date (Asia/Bangkok), not the UTC date, for "today" rules. */
export function resortTodayIso(now = Date.now()): string {
	return new Date(now + RESORT_OFFSET_MS).toISOString().slice(0, 10);
}

export const DAY_MS = 86_400_000;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "5 Dec 2026" for a resort calendar date (YYYY-MM-DD). `weekday` adds the day ("Sat 5 Dec 2026"); `year: false` drops the year. */
export function resortDateLabel(iso: string, { weekday = false, year = true }: { weekday?: boolean; year?: boolean } = {}): string {
	// Fixed English names: the same words on every host, whatever its locale data.
	const [y, m, d] = iso.split('-').map(Number);
	const parts = [String(d), MONTHS[m - 1]];
	if (weekday) parts.unshift(WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]);
	if (year) parts.push(String(y));
	return parts.join(' ');
}

export function resortLocalParts(instant: number): { date: string; time: string; weekday: number } {
	const local = new Date(instant + RESORT_OFFSET_MS);
	const pad = (n: number) => String(n).padStart(2, '0');
	return {
		date: local.toISOString().slice(0, 10),
		time: `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`,
		weekday: local.getUTCDay()
	};
}

/** Date/time input interpreted on the resort clock; never the browser clock. */
export const resortDateTime = (date: string, time: string) => Date.parse(`${date}T${time}:00Z`) - RESORT_OFFSET_MS;
export const resortMidnight = (date: string) => resortDateTime(date, '00:00');
/** The resort midnight that starts the day an instant falls on. */
export const resortDay = (instant: number) => resortMidnight(resortTodayIso(instant));
/** Somebody who arrives before this long after midnight is a guest of the day before. */
export const LATE_ARRIVAL_MS = 6 * 3_600_000;
/**
 * The hotel day a late arrival belongs to: until 06:00 it is still yesterday. Only arrivals follow this (who is
 * still due, check-in without a reason, "did not arrive", no-show); prices, nights, availability, reports and
 * papers keep the calendar day (resortTodayIso).
 */
export const lateArrivalDay = (now = Date.now()) => resortTodayIso(now - LATE_ARRIVAL_MS);
export const resortTime24 = (instant: number) => resortLocalParts(instant).time;
/** The resort day an instant falls on, for "a visit today" rules: its date, and its instants from `start` up to (not including) `end`. */
export function resortDayRange(now = Date.now()): { date: string; start: number; end: number } {
	const date = resortTodayIso(now);
	const start = resortMidnight(date);
	return { date, start, end: start + DAY_MS };
}
