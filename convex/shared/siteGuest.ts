import { v, type Infer } from 'convex/values';
import { addDays } from './dates';
import type { FeedStay } from './ical';
import { fromToday, guestDates, nightRuns, nightsAhead, onlyTonight, type Range } from './siteStays';

/**
 * A booking staff made for a guest of another site ("Add guest" on an imported stay). The site keeps the stay in its
 * calendar and that calendar keeps closing the nights; the booking stands beside it. `start` and `end` are the dates the
 * site had when staff last agreed with it, which the booking's own dates may leave.
 */
export const siteStayValidator = v.object({
	site: v.string(),
	sourceId: v.id('icalSources'),
	start: v.string(),
	end: v.string(),
	uid: v.optional(v.string()),
	link: v.optional(v.string()),
	/** What staff are asked on Today: the site no longer has the stay, or has it on the dates in `to`. Nothing changes before they answer. */
	ask: v.optional(v.union(v.literal('gone'), v.literal('moved'))),
	to: v.optional(v.object({ start: v.string(), end: v.string() })),
	/** The site dropped it and staff kept the booking: from then on it is a guest of ours. */
	kept: v.optional(v.literal(true))
});
export type SiteStayOf = Infer<typeof siteStayValidator>;

type Listed = Range & Pick<FeedStay, 'uid' | 'title' | 'link'> & { ours?: Range[]; left?: boolean; keptUntil?: number; open?: boolean };
type Row = { icalSourceId?: string; date: string };

const isIn = (range: Range, night: string) => range.start <= night && night < range.end;
/** The nights the site has for the guest now: its new dates while staff are asked about them. */
const there = (stay: SiteStayOf): Range => stay.to ?? stay;

/** The site the villa is paid on, as long as the booking is still its guest's. */
export const paidOnSite = (booking: { siteStay?: SiteStayOf } | null | undefined): string | undefined =>
	booking?.siteStay && !booking.siteStay.kept ? booking.siteStay.site : undefined;

/** Whether a night another site closed is this booking's own stay there, and nobody else's. */
export const isItsNight = (stay: SiteStayOf | undefined, row: Row) =>
	stay !== undefined && !stay.kept && row.icalSourceId === stay.sourceId && (isIn(stay, row.date) || isIn(there(stay), row.date));

/**
 * Whether a stay in that site's calendar is this booking's guest. Another reservation there on the same nights is
 * somebody else, and so is whatever the site lists after it dropped the stay for good.
 */
export function isItsStay(stay: SiteStayOf | undefined, listed: Range & { sourceId: string; link?: string; left?: boolean }) {
	if (!stay || stay.kept || listed.sourceId !== stay.sourceId || (stay.ask === 'gone' && !listed.left)) return false;
	const { start, end } = there(stay);
	return listed.start < end && start < listed.end && !(stay.link && listed.link && stay.link !== listed.link);
}

/**
 * What the site says of the stay now. `same` also when it joined it with its neighbours or cut it in two, as long as every
 * night is there; what a calendar only stopped listing for a while still counts as listed until the wait is over. Nights
 * the site has only from us say nothing, and once it dropped the stay only the same reservation brings it back.
 */
export function listingOf(stay: SiteStayOf, calendar: readonly Listed[], today: string, now: number): { is: 'same'; uid?: string; link?: string } | { is: 'gone' } | { is: 'moved'; to: Range } {
	if (stay.end <= today) return { is: 'same', link: stay.link };
	const at = (range: Range) => { const { start, end } = fromToday(range, today); return `${start} ${end}`; };
	const nightsOf = (item: Listed) => nightsAhead(item, today).filter(night => !item.ours?.some(range => isIn(range, night)));
	const all = calendar.filter(item => !item.open && !onlyTonight(stay.site, item, today, now) && nightsOf(item).length > 0);
	const byLink = stay.link ? all.find(item => item.link === stay.link) : undefined;
	const mine = byLink ? [byLink] : stay.link ? all.filter(item => !item.link) : all;
	const byUid = stay.uid ? mine.filter(item => item.uid === stay.uid) : [], itself = byLink ?? (byUid.length === 1 ? byUid[0] : undefined);
	if ((stay.ask === 'gone' || stay.kept) && !itself) return { is: 'gone' };
	const exact = mine.find(item => at(guestDates(item, today)) === at(stay));
	if (exact) return { is: 'same', uid: exact.uid, link: exact.link ?? stay.link };
	const moved = (item: Listed) => {
		const { start, end } = guestDates(item, today);
		// Sites cut off the days that passed; the first day we know stays.
		return { is: 'moved' as const, to: { start: start <= today && stay.start < start ? stay.start : start, end } };
	};
	if (byLink) return moved(byLink);
	const nights = nightsAhead(stay, today), left = nights.filter(night => mine.some(item => nightsOf(item).includes(night)));
	if (left.length === nights.length) return { is: 'same', link: stay.link };
	if (itself) return moved(itself);
	if (!left.length) return { is: 'gone' };
	const [first] = nightRuns(left);
	return { is: 'moved', to: { start: first.start === today ? stay.start : first.start, end: addDays(left[left.length - 1]) } };
}
